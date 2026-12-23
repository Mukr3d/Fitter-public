#!/usr/bin/env python3
"""Two-way sync this Fitter server with the online one.

Run it on the home server when the home server has internet:

    .venv/bin/python scripts/sync.py

Settings (from .env or the environment):
    SYNC_REMOTE=https://fitter.example.com            address of the online server
    SYNC_TOKEN=some-long-random-text                  same value on both servers

The script sends the home data to the online server, which merges it (newest
change wins per row), stores the result and sends the combined data back. The
home server then stores that same result. Custom exercise photos are copied too.
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def load_env() -> None:
    """Read ./.env (same file start.sh uses); real environment values win."""
    env_file = ROOT / ".env"
    if not env_file.is_file():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
            value = value[1:-1]
        os.environ.setdefault(key.strip(), value)


def request(url: str, token: str, *, method: str = "GET", body: bytes | None = None, timeout: int = 120):
    req = urllib.request.Request(url, data=body, method=method)
    req.add_header("X-Sync-Token", token)
    if body is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            return response.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:300]
        raise SystemExit(f"Sync failed: {method} {url} -> HTTP {exc.code}: {detail}")
    except urllib.error.URLError as exc:
        raise SystemExit(f"Sync failed: cannot reach {url} ({exc.reason}).")


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync Fitter with the online server")
    parser.add_argument("--remote", default=None, help="online server address (default SYNC_REMOTE)")
    parser.add_argument("--token", default=None, help="shared sync token (default SYNC_TOKEN)")
    parser.add_argument("--no-media", action="store_true", help="skip custom exercise photos")
    args = parser.parse_args()

    load_env()
    remote = (args.remote or os.getenv("SYNC_REMOTE", "")).strip().rstrip("/")
    token = (args.token or os.getenv("SYNC_TOKEN", "")).strip()
    if not remote or not token:
        print("Set SYNC_REMOTE and SYNC_TOKEN in .env first (see README).", file=sys.stderr)
        return 2

    # Import after load_env so FITTER_DB / MEDIA_DIR from .env are used.
    sys.path.insert(0, str(ROOT))
    from app.sync import apply_export, export_data, merge_exports

    print(f"Syncing with {remote} ...")
    remote_export = json.loads(request(f"{remote}/api/sync/export", token))
    local_export = export_data()
    candidate = merge_exports(local_export, remote_export)
    final = json.loads(
        request(
            f"{remote}/api/sync/merge",
            token,
            method="POST",
            body=json.dumps(candidate).encode("utf-8"),
        )
    )
    apply_export(final)

    counts = ", ".join(
        f"{name} {len(rows)}" for name, rows in final.get("tables", {}).items() if rows
    )
    print(f"Data synced: {counts or 'nothing yet'}")

    if not args.no_media:
        media_root = Path(os.getenv("MEDIA_DIR", str(ROOT / "data" / "media"))).expanduser()
        remote_files = {
            f["name"]: f["size"]
            for f in json.loads(request(f"{remote}/api/sync/media", token)).get("files", [])
        }
        local_files: dict[str, int] = {}
        if media_root.is_dir():
            for path in media_root.rglob("*"):
                if path.is_file():
                    local_files[path.relative_to(media_root).as_posix()] = path.stat().st_size

        uploaded = downloaded = 0
        for name, size in local_files.items():
            if name not in remote_files or remote_files[name] != size:
                payload = (media_root / name).read_bytes()
                req = urllib.request.Request(
                    f"{remote}/api/sync/media/{name}", data=payload, method="POST"
                )
                req.add_header("X-Sync-Token", token)
                try:
                    urllib.request.urlopen(req, timeout=120).read()
                    uploaded += 1
                except (urllib.error.HTTPError, urllib.error.URLError) as exc:
                    print(f"  photo {name}: upload failed ({exc})", file=sys.stderr)
        for name, size in remote_files.items():
            if name not in local_files or local_files[name] != size:
                payload = request(f"{remote}/api/sync/media/{name}", token)
                target = media_root / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(payload)
                downloaded += 1
        print(f"Photos synced: {uploaded} sent, {downloaded} received")

    print("Sync done.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
