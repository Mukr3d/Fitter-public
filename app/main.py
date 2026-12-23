import logging
import os
import secrets
from datetime import timedelta
from pathlib import Path

from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import inspect as sa_inspect
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError

from .backup import start_scheduler as start_backup_scheduler
from .db import Base, SessionLocal, engine
from fastapi.middleware.cors import CORSMiddleware

from .deps import SESSION_COOKIE, bearer_token
from .models import AuthSession, ClientOp, User, utcnow
from .routers import admin, auth, library, nutrition, profile, stats, sync, workouts
from .security import hash_password
from .seed import seed_reference
from .sync import ensure_sync_schema

logger = logging.getLogger("fitter")

ROOT = Path(__file__).resolve().parent.parent
STATIC_DIR = ROOT / "static"
MEDIA_DIR = Path(os.getenv("MEDIA_DIR", str(ROOT / "data" / "media")))
MEDIA_DIR.mkdir(parents=True, exist_ok=True)
(MEDIA_DIR / "exercises").mkdir(parents=True, exist_ok=True)

app = FastAPI(title="Fitter", docs_url=None, redoc_url=None)


@app.exception_handler(Exception)
async def unhandled_error(request: Request, exc: Exception):
    logger.exception("Unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse({"detail": "Something went wrong. Please try again."}, status_code=500)


def bootstrap_owner() -> None:
    """Create the owner account on first start if the users table is empty."""
    db = SessionLocal()
    try:
        if db.scalar(select(User.id).limit(1)):
            return
        username = os.getenv("OWNER_USERNAME", "admin").strip().lower()
        password = os.getenv("OWNER_PASSWORD")
        generated = password is None
        if generated:
            password = secrets.token_urlsafe(12)

        from .routers.admin import create_default_meals

        owner = User(
            username=username,
            password_hash=hash_password(password),
            full_name=os.getenv("OWNER_NAME", "Owner"),
            is_owner=True,
        )
        db.add(owner)
        db.flush()
        create_default_meals(db, owner.id)
        db.commit()

        if generated:
            password_file = ROOT / "data" / "owner-password.txt"
            password_file.parent.mkdir(exist_ok=True)
            password_file.write_text(f"{username}:{password}\n")
            password_file.chmod(0o600)
            logger.warning(
                "Created owner account '%s'. Password written to %s", username, password_file
            )
        else:
            logger.warning("Created owner account '%s' from OWNER_PASSWORD", username)
    finally:
        db.close()


def ensure_columns() -> None:
    """create_all never adds columns to existing tables, so patch them here."""
    inspector = sa_inspect(engine)
    tables = set(inspector.get_table_names())

    def columns_of(table: str) -> set[str]:
        return {column["name"] for column in inspector.get_columns(table)}

    with engine.begin() as connection:
        if "foods" in tables and "measure" not in columns_of("foods"):
            connection.execute(
                text("ALTER TABLE foods ADD COLUMN measure VARCHAR(10) NOT NULL DEFAULT 'weight'")
            )
            # Seeded foods with a real serving size behave like countable pieces.
            connection.execute(
                text("UPDATE foods SET measure = 'piece' WHERE serving_label != '100 g'")
            )
            logger.warning("Added foods.measure column")

        # Version counters let an offline edit be refused when the record changed
        # on another device in the meantime.
        for table in ("food_entries", "weight_entries"):
            if table in tables and "version" not in columns_of(table):
                connection.execute(
                    text(f"ALTER TABLE {table} ADD COLUMN version INTEGER NOT NULL DEFAULT 1")
                )
                logger.warning("Added %s.version column", table)


def prune_client_ops(days: int = 14) -> None:
    """Replay ids only matter while a queue could still be pending on a device."""
    cutoff = utcnow() - timedelta(days=days)
    db = SessionLocal()
    try:
        removed = db.query(ClientOp).filter(ClientOp.created_at < cutoff).delete()
        db.commit()
        if removed:
            logger.info("Pruned %s old offline replay ids", removed)
    finally:
        db.close()


@app.on_event("startup")
def on_startup() -> None:
    logging.basicConfig(level=logging.INFO)
    Base.metadata.create_all(engine)
    ensure_columns()
    prune_client_ops()
    db = SessionLocal()
    try:
        seed_reference(db)
    finally:
        db.close()
    bootstrap_owner()
    ensure_sync_schema()
    start_backup_scheduler()


def _session_user_id(request: Request) -> int | None:
    token = request.cookies.get(SESSION_COOKIE) or bearer_token(
        request.headers.get("authorization")
    )
    if not token:
        return None
    db = SessionLocal()
    try:
        session = db.get(AuthSession, token)
        return session.user_id if session else None
    finally:
        db.close()


OP_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def _stored_op(op_id: str, user_id: int) -> ClientOp | None:
    db = SessionLocal()
    try:
        row = db.get(ClientOp, op_id)
        if row is not None and row.user_id == user_id:
            return row
        return None
    finally:
        db.close()


def _remember_op(op_id: str, user_id: int, request: Request, status_code: int, body: bytes) -> None:
    db = SessionLocal()
    try:
        db.add(
            ClientOp(
                op_id=op_id,
                user_id=user_id,
                method=request.method,
                path=request.url.path,
                status_code=status_code,
                response=body.decode("utf-8", "replace"),
            )
        )
        db.commit()
    except IntegrityError:
        # Two replays of the same op raced; the first one is authoritative.
        db.rollback()
    finally:
        db.close()


@app.middleware("http")
async def replay_client_ops(request: Request, call_next):
    """Make replayed offline mutations idempotent.

    A queued write from the browser carries an X-Client-Op-Id. If that id was
    already applied, return the stored response instead of applying it again; a
    lost acknowledgement then costs nothing and no meal or set is logged twice.
    """
    op_id = (request.headers.get("x-client-op-id") or "").strip()[:64]
    queueable = (
        bool(op_id)
        and request.method in OP_METHODS
        and request.url.path.startswith("/api/")
        and not request.url.path.startswith("/api/auth/")
    )
    if not queueable:
        return await call_next(request)

    user_id = _session_user_id(request)
    if user_id is None:
        return await call_next(request)

    stored = _stored_op(op_id, user_id)
    if stored is not None:
        replay = Response(
            content=stored.response.encode("utf-8"),
            status_code=stored.status_code,
            media_type="application/json",
        )
        replay.headers["x-op-replay"] = "1"
        return replay

    response = await call_next(request)
    # Only applied writes are remembered. A rejection (409 conflict, 422, 5xx) must
    # stay retryable: after the user resolves a conflict the same op id is resent
    # and has to reach the endpoint instead of replaying the old error.
    if response.status_code >= 300:
        return response

    body = b"".join([chunk async for chunk in response.body_iterator])
    headers = {
        key: value
        for key, value in response.headers.items()
        if key.lower() not in ("content-length", "content-encoding")
    }
    rebuilt = Response(
        content=body,
        status_code=response.status_code,
        headers=headers,
        background=response.background,
    )
    _remember_op(op_id, user_id, request, response.status_code, body)
    return rebuilt


@app.middleware("http")
async def revalidate_assets(request: Request, call_next):
    """Make browsers re-check app files, so a fix reaches a phone that cached the old one."""
    response = await call_next(request)
    if request.url.path.startswith(("/js/", "/css/")):
        response.headers.setdefault("Cache-Control", "no-cache")
    return response


@app.get("/api/health")
def health():
    return {"status": "ok"}


app.include_router(auth.router)
app.include_router(profile.router)
app.include_router(nutrition.router)
app.include_router(library.router)
app.include_router(workouts.router)
app.include_router(stats.router)
app.include_router(admin.router)
app.include_router(sync.router)

# The installed Android/iOS app serves its own UI from localhost, so its
# requests to this server are cross-origin. It authenticates with a bearer token
# (no cookies), so credentials stay off. Added last on purpose: it must wrap the
# other middleware to add the headers to every answer, including preflights.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost",
        "https://localhost",
        "capacitor://localhost",
        "http://127.0.0.1",
        "http://localhost:8000",
        "http://127.0.0.1:8000",
    ],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["x-op-replay"],
)

app.mount("/media", StaticFiles(directory=MEDIA_DIR), name="media")
app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
