import os
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Cookie, Depends, Header, HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..calc import targets as calc_targets
from ..deps import SESSION_COOKIE, bearer_token, current_user, get_db
from ..models import AuthSession, User, WeightEntry
from ..schemas import LoginIn, PasswordIn
from ..security import hash_password, new_token, verify_password

router = APIRouter(prefix="/api/auth", tags=["auth"])

SESSION_DAYS = 30
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "0") == "1"


def latest_weight(db: Session, user_id: int) -> WeightEntry | None:
    return db.scalar(
        select(WeightEntry)
        .where(WeightEntry.user_id == user_id)
        .order_by(WeightEntry.date.desc())
        .limit(1)
    )


def user_payload(db: Session, user: User) -> dict:
    weight = latest_weight(db, user.id)
    weight_kg = weight.weight_kg if weight else None
    return {
        "id": user.id,
        "username": user.username,
        "full_name": user.full_name,
        "dob": user.dob.isoformat() if user.dob else None,
        "gender": user.gender,
        "height_cm": user.height_cm,
        "goal": user.goal,
        "activity_level": user.activity_level,
        "is_owner": user.is_owner,
        "current_weight": weight_kg,
        "current_weight_date": weight.date.isoformat() if weight else None,
        "overrides": {
            "calories": user.target_calories,
            "protein": user.target_protein,
            "carbs": user.target_carbs,
            "fat": user.target_fat,
        },
        "targets": calc_targets(user, weight_kg),
    }


def _start_session(db: Session, user: User, response: Response) -> str:
    token = new_token()
    expires = datetime.now(timezone.utc) + timedelta(days=SESSION_DAYS)
    db.add(AuthSession(token=token, user_id=user.id, expires_at=expires))
    db.commit()
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=SESSION_DAYS * 86400,
        httponly=True,
        samesite="lax",
        secure=COOKIE_SECURE,
        path="/",
    )
    return token


@router.post("/login")
def login(
    payload: LoginIn,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    username = payload.username.strip().lower()
    user = db.scalar(select(User).where(User.username == username))
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Incorrect username or password")
    token = _start_session(db, user, response)
    body = user_payload(db, user)
    # The installed app cannot read a cookie set for another origin, so it asks
    # for the token in the body and sends it back as a bearer header.
    if request.headers.get("x-fitter-client") == "app":
        body["token"] = token
    return body


@router.post("/logout")
def logout(
    response: Response,
    fitter_session: str | None = Cookie(default=None),
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
):
    token = fitter_session or bearer_token(authorization)
    if token:
        db.query(AuthSession).filter(AuthSession.token == token).delete()
        db.commit()
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"ok": True}


@router.get("/me")
def me(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return user_payload(db, user)


@router.post("/password")
def change_password(
    payload: PasswordIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    if not verify_password(payload.current_password, user.password_hash):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Current password is incorrect")
    if len(payload.new_password) < 8:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "New password must be at least 8 characters")
    user.password_hash = hash_password(payload.new_password)
    db.query(AuthSession).filter(AuthSession.user_id == user.id).delete()
    db.commit()
    return {"ok": True, "message": "Password updated. Please sign in again."}
