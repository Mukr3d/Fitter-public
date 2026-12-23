import os
from pathlib import Path

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..deps import current_user, get_db
from ..models import Exercise, ExerciseFavorite, MuscleGroup, User
from ..schemas import ExerciseIn

router = APIRouter(prefix="/api", tags=["library"])

MEDIA_DIR = Path(os.getenv("MEDIA_DIR", "data/media")) / "exercises"
MEDIA_DIR.mkdir(parents=True, exist_ok=True)
ALLOWED_IMAGE_TYPES = {"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp"}
MAX_IMAGE_BYTES = 5 * 1024 * 1024


def exercise_dict(ex: Exercise, favorite: bool = False) -> dict:
    return {
        "id": ex.id,
        "name": ex.name,
        "muscle": ex.muscle,
        "secondary": [m for m in ex.secondary.split(",") if m],
        "equipment": ex.equipment,
        "difficulty": ex.difficulty,
        "type": ex.ex_type,
        "instructions": ex.instructions,
        "image": f"/media/exercises/{ex.image}" if ex.image else None,
        "favorite": favorite,
        "custom": ex.created_by is not None,
    }


def visible(ex: Exercise, user: User) -> bool:
    return ex.created_by is None or ex.created_by == user.id


@router.get("/muscles")
def muscles(db: Session = Depends(get_db), user: User = Depends(current_user)):
    groups = db.scalars(select(MuscleGroup).order_by(MuscleGroup.position)).all()
    return [{"slug": g.slug, "name": g.name, "region": g.region} for g in groups]


@router.get("/exercises")
def list_exercises(
    muscle: str | None = Query(default=None, max_length=30),
    q: str = Query(default="", max_length=100),
    equipment: str | None = Query(default=None, max_length=60),
    favorites: bool = Query(default=False),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    stmt = select(Exercise).where(
        or_(Exercise.created_by.is_(None), Exercise.created_by == user.id)
    )
    if muscle:
        stmt = stmt.where(or_(Exercise.muscle == muscle, Exercise.secondary.ilike(f"%{muscle}%")))
    if q.strip():
        stmt = stmt.where(Exercise.name.ilike(f"%{q.strip()}%"))
    if equipment:
        stmt = stmt.where(Exercise.equipment == equipment)
    exercises = list(db.scalars(stmt.order_by(Exercise.name)))

    favorite_ids = set(
        db.scalars(
            select(ExerciseFavorite.exercise_id).where(ExerciseFavorite.user_id == user.id)
        )
    )
    if favorites:
        exercises = [e for e in exercises if e.id in favorite_ids]
    return [exercise_dict(e, e.id in favorite_ids) for e in exercises]


@router.get("/exercises/{exercise_id}")
def get_exercise(
    exercise_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    ex = db.get(Exercise, exercise_id)
    if not ex or not visible(ex, user):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Exercise not found")
    favorite = db.scalar(
        select(ExerciseFavorite).where(
            ExerciseFavorite.user_id == user.id, ExerciseFavorite.exercise_id == ex.id
        )
    )
    data = exercise_dict(ex, bool(favorite))
    data["muscle_name"] = db.scalar(
        select(MuscleGroup.name).where(MuscleGroup.slug == ex.muscle)
    )
    return data


@router.post("/exercises", status_code=201)
def create_exercise(
    payload: ExerciseIn, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    if not db.scalar(select(MuscleGroup).where(MuscleGroup.slug == payload.muscle)):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Unknown muscle group")
    ex = Exercise(**payload.model_dump(), created_by=user.id)
    db.add(ex)
    db.commit()
    db.refresh(ex)
    return exercise_dict(ex)


@router.put("/exercises/{exercise_id}")
def update_exercise(
    exercise_id: int,
    payload: ExerciseIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    ex = db.get(Exercise, exercise_id)
    if not ex or ex.created_by != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Custom exercise not found")
    for field, value in payload.model_dump().items():
        setattr(ex, field, value)
    db.commit()
    db.refresh(ex)
    return exercise_dict(ex)


@router.delete("/exercises/{exercise_id}", status_code=204)
def delete_exercise(
    exercise_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    ex = db.get(Exercise, exercise_id)
    if not ex or ex.created_by != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Custom exercise not found")
    if ex.image:
        (MEDIA_DIR / ex.image).unlink(missing_ok=True)
    db.delete(ex)
    db.commit()


@router.post("/exercises/{exercise_id}/favorite")
def toggle_favorite(
    exercise_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    ex = db.get(Exercise, exercise_id)
    if not ex or not visible(ex, user):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Exercise not found")
    existing = db.scalar(
        select(ExerciseFavorite).where(
            ExerciseFavorite.user_id == user.id, ExerciseFavorite.exercise_id == exercise_id
        )
    )
    if existing:
        db.delete(existing)
        db.commit()
        return {"favorite": False}
    db.add(ExerciseFavorite(user_id=user.id, exercise_id=exercise_id))
    db.commit()
    return {"favorite": True}


@router.post("/exercises/{exercise_id}/image")
async def upload_image(
    exercise_id: int,
    file: UploadFile = File(...),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    ex = db.get(Exercise, exercise_id)
    if not ex or ex.created_by != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Custom exercise not found")
    ext = ALLOWED_IMAGE_TYPES.get(file.content_type or "")
    if not ext:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Use a PNG, JPEG or WebP image")
    content = await file.read(MAX_IMAGE_BYTES + 1)
    if len(content) > MAX_IMAGE_BYTES:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Image must be under 5 MB")

    filename = f"{ex.id}{ext}"
    (MEDIA_DIR / filename).write_bytes(content)
    if ex.image and ex.image != filename:
        (MEDIA_DIR / ex.image).unlink(missing_ok=True)
    ex.image = filename
    db.commit()
    return {"image": f"/media/exercises/{filename}"}
