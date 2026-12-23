"""Server-to-server sync endpoints.

Protected by a shared secret in the X-Sync-Token header (env SYNC_TOKEN). One
server (usually the online one) runs with SYNC_TOKEN set and accepts the home
server's merge. When SYNC_TOKEN is empty these endpoints refuse every request.
"""

import os
import secrets
from pathlib import Path

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from fastapi.responses import FileResponse

from ..sync import apply_export, export_data, merge_exports

router = APIRouter(prefix="/api/sync", tags=["sync"])

ROOT = Path(__file__).resolve().parent.parent.parent
MEDIA_ROOT = Path(os.getenv("MEDIA_DIR", str(ROOT / "data" / "media"))).expanduser()
MAX_MEDIA_BYTES = 10 * 1024 * 1024


def require_sync_token(x_sync_token: str | None = Header(default=None)) -> None:
    expected = os.getenv("SYNC_TOKEN", "").strip()
    if not expected:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Sync is off on this server. Set SYNC_TOKEN in .env and restart.",
        )
    if not x_sync_token or not secrets.compare_digest(x_sync_token, expected):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Bad sync token")


def _media_path(name: str) -> Path:
    root = MEDIA_ROOT.resolve()
    target = (root / name).resolve()
    if not target.is_relative_to(root) or target == root:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Bad file name")
    return target


@router.get("/export", dependencies=[Depends(require_sync_token)])
def sync_export():
    return export_data()


@router.post("/merge", dependencies=[Depends(require_sync_token)])
def sync_merge(incoming: dict):
    """Merge the caller's snapshot with ours, store it, return the result."""
    current = export_data()
    merged = merge_exports(current, incoming)
    apply_export(merged)
    return export_data()


@router.get("/media", dependencies=[Depends(require_sync_token)])
def sync_media_index():
    root = MEDIA_ROOT
    files = []
    if root.is_dir():
        for path in sorted(root.rglob("*")):
            if path.is_file():
                files.append(
                    {"name": path.relative_to(root).as_posix(), "size": path.stat().st_size}
                )
    return {"files": files}


@router.get("/media/{name:path}", dependencies=[Depends(require_sync_token)])
def sync_media_get(name: str):
    target = _media_path(name)
    if not target.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "File not found")
    return FileResponse(target)


@router.post("/media/{name:path}", dependencies=[Depends(require_sync_token)])
async def sync_media_put(name: str, request: Request):
    target = _media_path(name)
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > MAX_MEDIA_BYTES:
            raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "File is too large")
        chunks.append(chunk)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b"".join(chunks))
    return {"name": name, "size": total}
