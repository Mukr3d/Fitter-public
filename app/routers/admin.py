from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..deps import current_user, get_db, owner_only
from ..models import AuthSession, MealCategory, User
from ..schemas import UserIn
from ..security import hash_password
from .auth import user_payload

router = APIRouter(prefix="/api/users", tags=["users"])

DEFAULT_MEALS = [("Breakfast", 0), ("Lunch", 1), ("Dinner", 2), ("Snacks", 3)]


def create_default_meals(db: Session, user_id: int) -> None:
    for name, position in DEFAULT_MEALS:
        db.add(MealCategory(user_id=user_id, name=name, position=position))


@router.get("")
def list_users(owner: User = Depends(owner_only), db: Session = Depends(get_db)):
    users = db.scalars(select(User).order_by(User.id)).all()
    return [
        {
            "id": u.id,
            "username": u.username,
            "full_name": u.full_name,
            "is_owner": u.is_owner,
            "created_at": u.created_at.isoformat() if u.created_at else None,
        }
        for u in users
    ]


@router.post("", status_code=201)
def create_user(
    payload: UserIn, owner: User = Depends(owner_only), db: Session = Depends(get_db)
):
    username = payload.username.strip().lower()
    if db.scalar(select(User).where(User.username == username)):
        raise HTTPException(status.HTTP_409_CONFLICT, "That username is already taken")

    user = User(
        username=username,
        password_hash=hash_password(payload.password),
        full_name=payload.full_name.strip(),
        is_owner=payload.is_owner,
        goal="maintain",
        activity_level="moderate",
        gender="male",
    )
    db.add(user)
    db.flush()
    create_default_meals(db, user.id)
    db.commit()
    db.refresh(user)
    return {
        "id": user.id,
        "username": user.username,
        "full_name": user.full_name,
        "is_owner": user.is_owner,
    }


@router.post("/{user_id}/password")
def reset_password(
    user_id: int,
    payload: dict,
    owner: User = Depends(owner_only),
    db: Session = Depends(get_db),
):
    password = str(payload.get("password", ""))
    if len(password) < 8:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Password must be at least 8 characters")
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found")
    user.password_hash = hash_password(password)
    db.query(AuthSession).filter(AuthSession.user_id == user.id).delete()
    db.commit()
    return {"ok": True}


@router.delete("/{user_id}", status_code=204)
def delete_user(
    user_id: int, owner: User = Depends(owner_only), db: Session = Depends(get_db)
):
    if user_id == owner.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "You cannot delete your own account")
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found")
    remaining_owners = db.scalar(
        select(func.count()).select_from(User).where(User.is_owner.is_(True), User.id != user_id)
    )
    if user.is_owner and not remaining_owners:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Keep at least one owner account")
    db.delete(user)
    db.commit()
