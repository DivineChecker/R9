"""Import an explicitly selected, bounded workspace into a new container folder."""
import base64
import json
from pathlib import Path
import re
import sys


def main():
    name = sys.argv[1]
    if not re.fullmatch(r"rev9-import-[a-z0-9-]{12,62}", name):
        raise ValueError("Invalid directory")
    rows = json.load(sys.stdin)
    if not isinstance(rows, list) or not 1 <= len(rows) <= 300:
        raise ValueError("Invalid file count")
    project = Path("/workspace") / name
    files = {}
    size = 0
    for entry in rows:
        path = entry["path"]
        if not isinstance(path, str) or not 1 <= len(path) <= 240 or re.search(r"[\\:\x00-\x1f]", path):
            raise ValueError("Invalid path")
        if any(part in {"", ".", "..", "__proto__", "constructor", "prototype"} for part in path.split("/")):
            raise ValueError("Invalid path")
        if path in files:
            raise ValueError("Repeated path")
        data = base64.b64decode(entry["data"], validate=True)
        size += len(data)
        if size > 2_000_000 or len(data) > 750_000:
            raise ValueError("Workspace exceeds upload limits")
        files[path] = data

    # The broker chooses an unused directory. Never update an existing copy.
    project.mkdir(mode=0o700)
    for path, data in files.items():
        target = project / path
        target.parent.mkdir(exist_ok=True, parents=True)
        with target.open("xb") as output:
            output.write(data)


if __name__ == "__main__":
    main()
