import os
from pathlib import Path

import requests

STORAGE_BASE = (os.environ.get("INTEGRATION_PROXY_URL") or "").strip() or "https://integrations.emergentagent.com"
STORAGE_URL = STORAGE_BASE.rstrip("/") + "/objstore/api/v1/storage"
APP_NAME = "rev9-studio"


LOCAL_DIR = os.environ.get("STORAGE_DIR")


def storage_key() -> str:
    key = os.environ.get("EMERGENT_STORAGE_KEY")
    if not key:
        raise RuntimeError("EMERGENT_STORAGE_KEY is not set")
    return key


def put_object(path: str, data: bytes, content_type: str) -> dict:
    if LOCAL_DIR:
        target = Path(LOCAL_DIR) / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return {"path": path}
    resp = requests.put(f"{STORAGE_URL}/objects/{path}",
                        headers={"X-Storage-Key": storage_key(), "Content-Type": content_type},
                        data=data, timeout=120)
    resp.raise_for_status()
    return resp.json()


def get_object(path: str) -> tuple[bytes, str]:
    if LOCAL_DIR:
        return (Path(LOCAL_DIR) / path).read_bytes(), "application/octet-stream"
    resp = requests.get(f"{STORAGE_URL}/objects/{path}",
                        headers={"X-Storage-Key": storage_key()}, timeout=60)
    resp.raise_for_status()
    return resp.content, resp.headers.get("Content-Type", "application/octet-stream")
