"""Search parsing for each provider, secret refusal, and which screenshots a replay shows."""
import asyncio, sys
import pytest
sys.path.insert(0, "/app/backend")
import providers, replays, web


def test_provider_search(monkeypatch):
    sent = {}
    replies = {
        "openai": {"output": [{"type": "web_search_call"}, {"type": "message", "content": [{"type": "output_text", "text": "v9", "annotations": [{"type": "url_citation", "url": "https://a.dev"}]}]}], "usage": {"total_tokens": 7}},
        "anthropic": {"content": [{"type": "server_tool_use"}, {"type": "text", "text": "v9", "citations": [{"url": "https://a.dev"}]}], "usage": {"input_tokens": 3, "output_tokens": 4}},
    }

    async def fake(url, name, **kw):
        sent[name] = (url, kw["json"]); return replies[name]
    monkeypatch.setattr(web, "post", fake); monkeypatch.setattr(web, "key_for", lambda c: "k")
    for p, path in (("openai", "/responses"), ("anthropic", "/messages")):
        text, tokens = asyncio.run(web.provider_search("vite", {"provider": p, "name": p, "model": "m"}))
        assert tokens == 7 and "https://a.dev" in text and sent[p][0].endswith(path)


def test_secrets_refused():
    for call in (web.search("u", "why does sk-abcdefghijklmnop fail"), web.read_page("https://a.dev/?api_key=12345678")):
        with pytest.raises(web.WebError):
            asyncio.run(call)


def test_replay_shots():
    checks = [{"name": f"flow-{i}", "viewport": "desktop", "ok": i % 3 != 0, "shot_id": str(i)} for i in range(30)]
    shots = replays.pick_shots(checks)
    assert len(shots) == replays.MAX_SHOTS and [int(s["id"]) for s in shots] == sorted(int(s["id"]) for s in shots)
    assert replays.pick_shots([]) == []
