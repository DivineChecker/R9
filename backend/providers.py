import asyncio
import base64
import json
import os
import time

import httpx

from core import db, load_file, unseal

PROVIDERS = {
    "anthropic": ("Anthropic", "https://api.anthropic.com/v1", "anthropic"),
    "openai": ("OpenAI", "https://api.openai.com/v1", "openai"),
    "gemini": ("Google Gemini", "https://generativelanguage.googleapis.com/v1beta/openai", "openai"),
    "openrouter": ("OpenRouter", "https://openrouter.ai/api/v1", "openai"),
    "rev9": ("Rev9", "https://api.rev9.top/v1", "auto"),
    "deepseek": ("DeepSeek", "https://api.deepseek.com/v1", "openai"),
    "groq": ("Groq", "https://api.groq.com/openai/v1", "openai"),
    "mistral": ("Mistral", "https://api.mistral.ai/v1", "openai"),
    "xai": ("xAI", "https://api.x.ai/v1", "openai"),
    "together": ("Together AI", "https://api.together.xyz/v1", "openai"),
}
BUILTIN_MODEL = "claude-sonnet-5-5"
SESSION_KEYS: dict[tuple[str, str], tuple[str, float]] = {}
TIMEOUT = httpx.Timeout(300, connect=15)


class ModelError(Exception):
    def __init__(self, message: str, retry: bool = False):
        super().__init__(message)
        self.retry = retry


class KeyUnavailable(Exception):
    pass


def builtin_available() -> bool:
    return bool(os.environ.get("EMERGENT_LLM_KEY"))


def endpoint(conn: dict) -> tuple[str, str]:
    if conn["provider"] == "builtin":
        base = (os.environ.get("INTEGRATION_PROXY_URL") or "").strip() or "https://integrations.emergentagent.com"
        return base.rstrip("/") + "/llm", "openai"
    _, base, fmt = PROVIDERS[conn["provider"]]
    if fmt == "auto":
        fmt = "anthropic" if "claude" in conn.get("model", "").lower() else "openai"
    return base, fmt


def key_for(conn: dict) -> str:
    if conn["provider"] == "builtin":
        return os.environ["EMERGENT_LLM_KEY"]
    if conn["storage"] == "server":
        return unseal(conn["key_enc"])
    key, expires = SESSION_KEYS.get((conn["user_id"], conn["id"]), ("", 0))
    if not key or expires < time.time():
        raise KeyUnavailable("Your AI key is only available while Rev9 Studio is open in a tab.")
    return key


def headers(key: str, fmt: str) -> dict:
    return {"x-api-key": key, "anthropic-version": "2023-06-01"} if fmt == "anthropic" else {"Authorization": "Bearer " + key}


def explain(status: int, name: str, body: str) -> ModelError:
    if status in (401, 403):
        return ModelError(f"{name} rejected the key. Check it in AI connections.")
    if status == 402 or "budget_exceeded" in body or "insufficient_quota" in body:
        return ModelError(f"{name} says this account is out of credit.")
    if status == 429:
        return ModelError(f"{name} is limiting requests right now.", True)
    if status >= 500:
        return ModelError(f"{name} is having trouble (HTTP {status}).", True)
    try:
        detail = json.loads(body)
        detail = detail[0] if isinstance(detail, list) else detail
        error = detail.get("error", detail)
        message = error.get("message") if isinstance(error, dict) else str(error)
    except (ValueError, AttributeError):
        message = body
    return ModelError(f"{name} could not handle the request: {str(message)[:300]}")


async def list_models(conn: dict, key: str) -> list[str]:
    base, fmt = endpoint(conn)
    if conn["provider"] == "rev9":
        fmt = "openai"
    try:
        async with httpx.AsyncClient(timeout=20) as client:
            r = await client.get(base + "/models", headers=headers(key, fmt), params={"limit": 200} if fmt == "anthropic" else None)
    except httpx.HTTPError:
        raise ModelError("The provider could not be reached.")
    if r.status_code != 200:
        raise explain(r.status_code, conn["name"], r.text)
    body = r.json()
    items = body if isinstance(body, list) else body.get("data") or body.get("models") or []
    skip = ("embed", "whisper", "tts", "dall-e", "moderation", "transcribe", "image", "audio", "realtime", "sora", "veo", "imagen")
    ids = {(i.get("id") or i.get("name") or "").removeprefix("models/") for i in items if isinstance(i, dict)}
    return sorted(i for i in ids if i and not any(s in i.lower() for s in skip))


async def resolve_images(messages: list[dict], vision: bool) -> list[dict]:
    refs = [p["file_id"] for m in messages if isinstance(m["content"], list) for p in m["content"] if p["type"] == "file_ref"]
    keep = set(refs[-4:]) if vision else set()
    out = []
    for m in messages:
        if isinstance(m["content"], list):
            parts = []
            for p in m["content"]:
                record = p["type"] == "file_ref" and p["file_id"] in keep and await db.files.find_one({"id": p["file_id"]})
                if record:
                    data = base64.b64encode(await load_file(record)).decode()
                    parts.append({"type": "image_url", "image_url": {"url": f"data:{record['content_type']};base64,{data}"}})
                elif p["type"] == "file_ref":
                    parts.append({"type": "text", "text": f"[image {p['name']} not shown]"})
                else:
                    parts.append(p)
            m = {**m, "content": parts}
        out.append(m)
    return out


def to_anthropic(messages: list[dict]) -> list[dict]:
    out: list[dict] = []

    def add(role: str, blocks: list[dict]):
        if out and out[-1]["role"] == role:
            out[-1]["content"] += blocks
        else:
            out.append({"role": role, "content": blocks})

    for m in messages:
        if m["role"] == "tool":
            add("user", [{"type": "tool_result", "tool_use_id": m["tool_call_id"], "content": m["content"] or "(empty)"}])
        elif m["role"] == "assistant":
            blocks = [{"type": "text", "text": m["content"]}] if m["content"] else []
            blocks += [{"type": "tool_use", "id": c["id"], "name": c["function"]["name"], "input": json.loads(c["function"]["arguments"])}
                       for c in m.get("tool_calls", [])]
            add("assistant", blocks or [{"type": "text", "text": "(no reply)"}])
        else:
            parts = m["content"] if isinstance(m["content"], list) else [{"type": "text", "text": m["content"]}]
            add("user", [p if p["type"] == "text" else {"type": "image", "source": {
                "type": "base64", "media_type": p["image_url"]["url"][5:].split(";")[0], "data": p["image_url"]["url"].split(",", 1)[1]}} for p in parts])
    out[-1]["content"][-1] = {**out[-1]["content"][-1], "cache_control": {"type": "ephemeral"}}
    return out


async def sse(response: httpx.Response):
    async for line in response.aiter_lines():
        if line.startswith("data:"):
            data = line[5:].strip()
            if data == "[DONE]":
                return
            if data:
                yield json.loads(data)


def finish_calls(calls: dict) -> list[dict]:
    out = []
    for index in sorted(calls):
        c = calls[index]
        try:
            args = json.loads(c["args"] or "{}")
            bad = not isinstance(args, dict)
        except ValueError:
            bad = True
        out.append({"id": c["id"] or f"call_{index}_{int(time.time() * 1000)}", "name": c["name"], "args": {} if bad else args, "bad": bad})
    return out


async def stream_openai(client, base, key, conn, system, messages, tools, on_text):
    cap = "max_completion_tokens" if conn["provider"] == "openai" else "max_tokens"
    body = {"model": conn["model"], "stream": True, "stream_options": {"include_usage": True}, cap: 16000,
            "messages": [{"role": "system", "content": system}, *messages]}
    if tools:
        body["tools"] = [{"type": "function", "function": t} for t in tools]
    text, calls, usage = "", {}, 0
    async with client.stream("POST", base + "/chat/completions", headers=headers(key, "openai"), json=body) as r:
        if r.status_code != 200:
            raise explain(r.status_code, conn["name"], (await r.aread()).decode(errors="replace"))
        async for ev in sse(r):
            if ev.get("error"):
                raise ModelError(f"{conn['name']} stopped unexpectedly.", True)
            usage = (ev.get("usage") or {}).get("total_tokens") or usage
            for choice in ev.get("choices") or []:
                delta = choice.get("delta") or {}
                if delta.get("content"):
                    text += delta["content"]
                    await on_text(text)
                for c in delta.get("tool_calls") or []:
                    slot = calls.setdefault(c.get("index", len(calls)), {"id": "", "name": "", "args": ""})
                    fn = c.get("function") or {}
                    slot["id"] = c.get("id") or slot["id"]
                    slot["name"] = fn.get("name") or slot["name"]
                    slot["args"] += fn.get("arguments") or ""
    return text, finish_calls(calls), usage


async def stream_anthropic(client, base, key, conn, system, messages, tools, on_text):
    body = {"model": conn["model"], "stream": True, "max_tokens": 16000, "messages": to_anthropic(messages),
            "system": [{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}]}
    if tools:
        body["tools"] = [{"name": t["name"], "description": t["description"], "input_schema": t["parameters"]} for t in tools]
    text, calls, usage = "", {}, 0
    async with client.stream("POST", base + "/messages", headers=headers(key, "anthropic"), json=body) as r:
        if r.status_code != 200:
            raise explain(r.status_code, conn["name"], (await r.aread()).decode(errors="replace"))
        async for ev in sse(r):
            kind = ev.get("type")
            if kind == "error":
                raise ModelError(f"{conn['name']} stopped unexpectedly.", True)
            if kind == "message_start":
                u = ev["message"].get("usage") or {}
                usage += sum(u.get(k) or 0 for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"))
            elif kind == "message_delta":
                usage += (ev.get("usage") or {}).get("output_tokens") or 0
            elif kind == "content_block_start" and ev["content_block"]["type"] == "tool_use":
                calls[ev["index"]] = {"id": ev["content_block"]["id"], "name": ev["content_block"]["name"], "args": ""}
            elif kind == "content_block_delta":
                if ev["delta"]["type"] == "text_delta":
                    text += ev["delta"]["text"]
                    await on_text(text)
                elif ev["delta"]["type"] == "input_json_delta":
                    calls[ev["index"]]["args"] += ev["delta"]["partial_json"]
    return text, finish_calls(calls), usage


async def complete(user_id: str, system: str, messages: list[dict], tools: list[dict], on_text) -> dict:
    """Try the customer's connections in order. Only rate limits and provider outages move on to the next one."""
    conns = await db.connections.find({"user_id": user_id}, {"_id": 0}).sort("position", 1).to_list(20)
    if not conns:
        raise ModelError("Connect an AI provider first.")
    last: Exception = ModelError("No AI connection is available.")
    for conn in conns:
        try:
            key = key_for(conn)
        except KeyUnavailable as error:
            last = error
            continue
        base, fmt = endpoint(conn)
        ready = await resolve_images(messages, conn.get("vision", True))
        for attempt in range(4):
            try:
                async with httpx.AsyncClient(timeout=TIMEOUT) as client:
                    send = stream_anthropic if fmt == "anthropic" else stream_openai
                    text, calls, usage = await send(client, base, key, conn, system, ready, tools, on_text)
                return {"text": text, "calls": calls, "tokens": usage, "model": conn["model"]}
            except (httpx.HTTPError, ModelError) as error:
                last = error if isinstance(error, ModelError) else ModelError(f"{conn['name']} could not be reached.", True)
                if not last.retry:
                    raise last
                await asyncio.sleep(2 ** attempt * 2)
    raise last
