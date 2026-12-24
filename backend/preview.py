"""Serves apps that run on the Rev9 server itself. Every page is forced into an opaque origin, so an app's
code can never read the studio's cookies or session."""
import json
import re

import httpx
from fastapi import APIRouter, HTTPException, Request, Response

from core import db

router = APIRouter(prefix="/api")
METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]
DROP_IN = {"host", "cookie", "authorization-studio", "content-length", "connection", "accept-encoding", "origin", "referer"}
KEEP_OUT = {"content-type", "cache-control", "content-disposition"}
SHIM = """<base href="%(p)s"><script>(()=>{const P=%(j)s,B=P.slice(0,-1),O=location.origin;
const fix=u=>{u=String(u);if(u.startsWith(O+'/'))u=u.slice(O.length);return u.startsWith('/')&&!u.startsWith('//')&&!u.startsWith(P)?B+u:u};
try{history.replaceState(null,'',location.href.slice(O.length).replace(P,'/'))}catch(e){}
const store=()=>{const m=new Map();return{getItem:k=>m.has(String(k))?m.get(String(k)):null,setItem:(k,v)=>{m.set(String(k),String(v))},removeItem:k=>{m.delete(String(k))},clear:()=>m.clear(),key:i=>[...m.keys()][i]??null,get length(){return m.size}}};
for(const n of['localStorage','sessionStorage'])try{window[n].length}catch(e){Object.defineProperty(window,n,{value:store()})}
const f=window.fetch;window.fetch=(i,o)=>f(i instanceof Request?new Request(fix(i.url),i):fix(i),o);
const x=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u,...r){return x.call(this,m,fix(u),...r)};
addEventListener('click',e=>{const a=e.target.closest&&e.target.closest('a[href]');if(!a||e.defaultPrevented||a.target)return;const h=a.getAttribute('href');if(h.startsWith('/')&&!h.startsWith('//')){e.preventDefault();location.href=fix(h)}else if(h.startsWith('#')){e.preventDefault();location.hash=h}})
})()</script>"""


def rewrite(body: bytes, kind: str, prefix: str) -> bytes:
    text = body.decode(errors="replace")
    if "text/html" in kind:
        text = re.sub(r'(\s(?:src|href|action|poster)=["\'])/(?!/)', lambda m: m.group(1) + prefix, text)
        shim = SHIM % {"p": prefix, "j": json.dumps(prefix)}
        text, count = re.subn(r"(<head[^>]*>)", lambda m: m.group(1) + shim, text, count=1, flags=re.I)
        if not count:
            text = shim + text
    elif "javascript" in kind:
        text = re.sub(r"([\"'`])/(assets|static|src|node_modules|images|img|@vite|@id|@react-refresh|_next)/", lambda m: f"{m.group(1)}{prefix}{m.group(2)}/", text)
    elif "text/css" in kind:
        text = re.sub(r"url\(([\"']?)/(?!/)", lambda m: f"url({m.group(1)}{prefix}", text)
    return text.encode()


async def forward(request: Request, port: int, path: str, prefix: str) -> Response:
    cors = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*",
            "Content-Security-Policy": "sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads", "X-Content-Type-Options": "nosniff"}
    if request.method == "OPTIONS":
        return Response(status_code=204, headers={**cors, "Access-Control-Allow-Headers": request.headers.get("access-control-request-headers", "*")})
    headers = {k: v for k, v in request.headers.items() if k.lower() not in DROP_IN and not k.lower().startswith("x-forwarded")}
    try:
        async with httpx.AsyncClient(timeout=60, follow_redirects=False) as client:
            r = await client.request(request.method, f"http://127.0.0.1:{port}/{path}", params=list(request.query_params.multi_items()),
                                     headers=headers, content=await request.body())
    except httpx.HTTPError:
        return Response("<h3 style='font-family:sans-serif;padding:2rem'>This app is asleep or restarting. Try again in a moment.</h3>", 503, cors, "text/html")
    out = {k: v for k, v in r.headers.items() if k.lower() in KEEP_OUT}
    location = r.headers.get("location")
    if location:
        out["Location"] = prefix + location.lstrip("/") if location.startswith("/") and not location.startswith("//") else location
    kind = r.headers.get("content-type", "")
    body = rewrite(r.content, kind, prefix) if any(k in kind for k in ("text/html", "javascript", "text/css")) else r.content
    return Response(body, r.status_code, {**out, **cors})


@router.api_route("/preview/{slug}/{path:path}", methods=METHODS)
async def preview(slug: str, path: str, request: Request):
    project = await db.projects.find_one({"preview_slug": slug, "driver": "local"})
    if not project or not project.get("port"):
        raise HTTPException(404)
    return await forward(request, project["port"], path, f"/api/preview/{slug}/")


@router.api_route("/live/{slug}/{path:path}", methods=METHODS)
async def live(slug: str, path: str, request: Request):
    pub = await db.publications.find_one({"slug": slug})
    project = pub and pub["status"] in ("live", "deploying") and await db.projects.find_one({"id": pub["project_id"], "driver": "local"})
    if not project or not project.get("pub_port"):
        return Response("<h3 style='font-family:sans-serif;padding:2rem'>This app is not online.</h3>", 404, media_type="text/html")
    return await forward(request, project["pub_port"], path, f"/api/live/{slug}/")
