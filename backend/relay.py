import asyncio
import os
import re
import shutil
import socket
from pathlib import Path

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse

from members import active_member
from providers import PROVIDERS

router = APIRouter(prefix="/api")
SCRIPT = Path(__file__).parent.parent / "frontend/server/studio-relay.mjs"
state: dict = {"process": None, "port": 0}


async def start():
    if not shutil.which("node") or not SCRIPT.exists():
        return
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        state["port"] = s.getsockname()[1]
    env = {"PATH": os.environ["PATH"], "RELAY_PORT": str(state["port"]), "COSTPERTOKEN_API_KEY": os.environ.get("COSTPERTOKEN_API_KEY", ""),
           "REV9_CF_MODE": os.environ.get("REV9_CF_MODE", "")}
    state["process"] = await asyncio.create_subprocess_exec("node", str(SCRIPT), env=env)


async def stop():
    if state["process"] and state["process"].returncode is None:
        state["process"].terminate()


async def forward(request: Request, member: dict):
    if not state["process"] or state["process"].returncode is not None:
        raise HTTPException(503, "The classic workspace's connection service is not running.")
    origin, site = request.headers.get("origin"), request.headers.get("sec-fetch-site")
    if site and site != "same-origin":
        raise HTTPException(403, "The API route requires a same-origin request.")
    base = f"http://127.0.0.1:{state['port']}"
    skip = {"host", "cookie", "authorization", "content-length", "connection", "x-studio-user", "accept-encoding"}
    headers = {k: v for k, v in request.headers.items() if k.lower() not in skip}
    if origin:
        headers["origin"] = base
    headers["x-studio-user"] = member["user_id"]
    client = httpx.AsyncClient(timeout=httpx.Timeout(300, connect=5))
    upstream = await client.send(client.build_request(request.method, base + request.url.path, params=request.query_params.multi_items(),
                                                      headers=headers, content=await request.body()), stream=True)

    async def body():
        try:
            async for chunk in upstream.aiter_raw():
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    keep = {k: v for k, v in upstream.headers.items() if k.lower() in ("content-type", "cache-control", "retry-after", "content-encoding")}
    return StreamingResponse(body(), upstream.status_code, {**keep, "X-Accel-Buffering": "no"})


@router.get("/usage/prices")
async def prices(request: Request, member: dict = Depends(active_member)):
    return await forward(request, member)


@router.post("/web/{path:path}")
async def web(path: str, request: Request, member: dict = Depends(active_member)):
    return await forward(request, member)


@router.api_route("/{provider}/{path:path}", methods=["GET", "POST"])
async def provider(provider: str, path: str, request: Request, member: dict = Depends(active_member)):
    if provider not in PROVIDERS or not re.fullmatch(r"models|messages|chat/completions", path):
        raise HTTPException(404)
    return await forward(request, member)
