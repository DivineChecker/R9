"""Web access for the agent. Pages are fetched by the relay's reader, which blocks private networks."""
import re

import httpx

from core import db, unseal
from providers import KeyUnavailable, ModelError, builtin_available, endpoint, explain, headers, key_for
from relay import state as relay

PAGE = 10_000
SECRET = re.compile(r"tvly-[\w-]{8,}|sk-[\w-]{10,}|gh[pousr]_\w{12,}|github_pat_\w{12,}|AIza[\w-]{20,}|\b(?:password|token|secret|api[_ -]?key)\s*[:=]\s*\S+", re.I)
ASK = "Search the web for the query below. Reply with the facts found, each with its source URL. Report only what the results say.\n\nQuery: "


class WebError(Exception):
    pass


def native(conn: dict) -> bool:
    return conn["provider"] in ("anthropic", "openai") or (conn["provider"] == "builtin" and builtin_available())


async def search_source(user_id: str, own_key: str | None) -> str | None:
    if own_key:
        return "Tavily"
    async for conn in db.connections.find({"user_id": user_id}).sort("position", 1):
        if native(conn):
            return conn["name"]
    return None


async def post(url: str, name: str, **kwargs) -> dict:
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(120, connect=15)) as client:
            r = await client.post(url, **kwargs)
    except httpx.HTTPError:
        raise WebError(f"{name} could not be reached.")
    if r.status_code != 200:
        raise WebError(str(explain(r.status_code, name, r.text)))
    return r.json()


async def tavily(query: str, key: str) -> str:
    data = await post("https://api.tavily.com/search", "Tavily", headers={"Authorization": "Bearer " + key},
                      json={"query": query, "search_depth": "basic", "max_results": 6})
    return "\n\n".join(f"{r.get('title', '')}\n{r.get('url', '')}\n{str(r.get('content', ''))[:1200]}" for r in data.get("results", []))


async def provider_search(query: str, conn: dict) -> tuple[str, int]:
    base, fmt = endpoint(conn)
    auth = headers(key_for(conn), fmt)
    if conn["provider"] == "openai":
        data = await post(base + "/responses", conn["name"], headers=auth, json={"model": conn["model"], "tools": [{"type": "web_search"}], "input": ASK + query})
        parts = [p for o in data.get("output", []) if o.get("type") == "message" for p in o.get("content", [])]
        links = {a["url"] for p in parts for a in p.get("annotations", []) if a.get("url")}
        text = "\n".join(p.get("text", "") for p in parts)
        tokens = (data.get("usage") or {}).get("total_tokens", 0)
    else:
        body = {"model": conn["model"], "max_tokens": 3000, "messages": [{"role": "user", "content": ASK + query}],
                "tools": [{"type": "web_search_20250305", "name": "web_search", "max_uses": 2}]}
        if fmt == "anthropic":
            data = await post(base + "/messages", conn["name"], headers=auth, json=body)
            parts = [p for p in data.get("content", []) if p.get("type") == "text"]
            links = {c["url"] for p in parts for c in p.get("citations") or [] if c.get("url")}
            text = "".join(p["text"] for p in parts)
            tokens = sum((data.get("usage") or {}).get(k) or 0 for k in ("input_tokens", "output_tokens"))
        else:
            data = await post(base + "/chat/completions", conn["name"], headers=auth, json=body)
            message = data["choices"][0]["message"]
            groups = (message.get("provider_specific_fields") or {}).get("citations") or []
            links = {c["url"] for g in groups for c in g or [] if c.get("url")}
            text = message.get("content") or ""
            tokens = (data.get("usage") or {}).get("total_tokens", 0)
    extra = [u for u in sorted(links) if u not in text]
    return text + ("\n\nSources:\n" + "\n".join(extra) if extra else ""), tokens


async def search(user_id: str, query: str) -> tuple[str, int]:
    if SECRET.search(query):
        raise WebError("Search queries must not contain keys or passwords.")
    user = await db.users.find_one({"user_id": user_id}, {"search_key_enc": 1}) or {}
    if user.get("search_key_enc"):
        return await tavily(query, unseal(user["search_key_enc"])) or "No results.", 0
    problem = "Web search is not set up. The user can add a search key under Settings. You can still open known addresses with read_page."
    async for conn in db.connections.find({"user_id": user_id}, {"_id": 0}).sort("position", 1):
        if native(conn):
            try:
                text, tokens = await provider_search(query, conn)
                return text or "No results.", tokens
            except (WebError, ModelError, KeyUnavailable) as error:
                problem = str(error)
    raise WebError(problem)


async def read_page(url: str, start: int = 0) -> str:
    if SECRET.search(url):
        raise WebError("Addresses must not contain keys or passwords.")
    if not relay["port"]:
        raise WebError("The page reader is not running.")
    for _ in range(5):
        try:
            async with httpx.AsyncClient(timeout=25) as client:
                r = await client.post(f"http://127.0.0.1:{relay['port']}/studio/read", json={"url": url})
        except httpx.HTTPError:
            raise WebError("The page took too long to answer.")
        page = r.json()
        if r.status_code != 200:
            raise WebError(page.get("error") or "The page could not be read.")
        if not page.get("redirect"):
            break
        url = page["redirect"]
    else:
        raise WebError("The page redirects too many times.")
    text = page["text"]
    start = max(start, 0)
    end = start + PAGE
    more = f"\n\n[{len(text) - end} more characters. Read on with start={end}]" if len(text) > end else ""
    limited = "\n[This page is mostly drawn by scripts, so text may be missing.]" if page.get("limited") else ""
    return f"{page['title']}\n{page['url']}{limited}\n\n{text[start:end]}{more}"
