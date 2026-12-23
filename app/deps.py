from datetime import datetime, timezone

from fastapi import Cookie, Depends, Header, HTTPException, status
from sqlalchemy.orm import Session

from .db import SessionLocal
from .models import AuthSession, User

SESSION_COOKIE = "fitter_session"


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def bearer_token(header: str | None) -> str | None:
    """Token from an "Authorization: Bearer <token>" header, or None.

    The installed mobile app cannot use a cross-origin cookie, so it sends the
    same session token as a header instead.
    """
    if not header:
        return None
    scheme, _, value = header.partition(" ")
    if scheme.lower() != "bearer":
        return None
    return value.strip() or None


def _utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def current_user(
    fitter_session: str | None = Cookie(default=None),
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
) -> User:
    token = fitter_session or bearer_token(authorization)
    if not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    session = db.get(AuthSession, token)
    if not session:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session expired")
    if _utc(session.expires_at) < datetime.now(timezone.utc):
        db.delete(session)
        db.commit()
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session expired")
    user = db.get(User, session.user_id)
    if not user:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Account not found")
    return user


def parse_record_version(raw: str | None) -> int | None:
    """Version sent with an edit (X-Record-Version), or None when not supplied."""
    if raw is None or raw == "":
        return None
    try:
        return int(raw)
    except ValueError:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid record version")


def check_record_version(raw: str | None, current: int, what: str = "record") -> None:
    """Refuse an edit built on a version that is no longer current."""
    expected = parse_record_version(raw)
    if expected is not None and expected != current:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"This {what} changed on another device. Reload it and try again.",
        )


def owner_only(user: User = Depends(current_user)) -> User:
    if not user.is_owner:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Owner access required")
    return user
