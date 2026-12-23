from datetime import date

from fastapi import APIRouter, Depends, Header, HTTPException, status
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from ..deps import check_record_version, current_user, get_db
from ..models import User, WeightEntry
from ..schemas import ProfileIn, WeightIn
from .auth import user_payload

router = APIRouter(prefix="/api", tags=["profile"])

VALID_GOALS = {"lose", "maintain", "gain"}
VALID_ACTIVITY = {"sedentary", "light", "moderate", "active", "very_active"}
VALID_GENDER = {"male", "female", "other"}


def weight_dict(entry: WeightEntry) -> dict:
    return {
        "id": entry.id,
        "date": entry.date.isoformat(),
        "weight_kg": entry.weight_kg,
        "body_fat": entry.body_fat,
        "note": entry.note,
        "version": entry.version or 1,
    }


@router.get("/profile")
def get_profile(user: User = Depends(current_user), db: Session = Depends(get_db)):
    payload = user_payload(db, user)
    payload["weights"] = [weight_dict(w) for w in recent_weights(db, user.id)]
    return payload


def recent_weights(db: Session, user_id: int, limit: int = 60) -> list[WeightEntry]:
    return list(
        db.scalars(
            select(WeightEntry)
            .where(WeightEntry.user_id == user_id)
            .order_by(desc(WeightEntry.date))
            .limit(limit)
        )
    )


@router.put("/profile")
def update_profile(
    payload: ProfileIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    data = payload.model_dump(exclude_unset=True)

    if "gender" in data and data["gender"] not in VALID_GENDER:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid gender")
    if "goal" in data and data["goal"] not in VALID_GOALS:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid goal")
    if "activity_level" in data and data["activity_level"] not in VALID_ACTIVITY:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid activity level")

    for field, value in data.items():
        if isinstance(value, str):
            value = value.strip()
        setattr(user, field, value)
    db.commit()
    db.refresh(user)
    return user_payload(db, user)


@router.get("/weights")
def list_weights(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return [weight_dict(w) for w in recent_weights(db, user.id, limit=500)]


@router.post("/weights", status_code=201)
def add_weight(
    payload: WeightIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    if payload.date > date.today():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Date cannot be in the future")

    entry = db.scalar(
        select(WeightEntry).where(
            WeightEntry.user_id == user.id, WeightEntry.date == payload.date
        )
    )
    if entry:
        entry.weight_kg = payload.weight_kg
        entry.body_fat = payload.body_fat
        entry.note = payload.note
        entry.version = (entry.version or 1) + 1
    else:
        entry = WeightEntry(
            user_id=user.id,
            date=payload.date,
            weight_kg=payload.weight_kg,
            body_fat=payload.body_fat,
            note=payload.note,
        )
        db.add(entry)
    db.commit()
    db.refresh(entry)
    return weight_dict(entry)


@router.delete("/weights/{entry_id}", status_code=204)
def delete_weight(
    entry_id: int,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    x_record_version: str | None = Header(default=None, alias="X-Record-Version"),
):
    entry = db.get(WeightEntry, entry_id)
    if not entry or entry.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Weight entry not found")
    check_record_version(x_record_version, entry.version or 1, "weigh-in")
    db.delete(entry)
    db.commit()
