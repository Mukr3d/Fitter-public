from datetime import date, datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..calc import estimate_1rm, set_volume
from ..deps import current_user, get_db
from ..models import Exercise, Routine, RoutineExercise, User, WorkoutSession, WorkoutSet
from ..schemas import RoutineIn, SessionIn, SessionUpdate, SetIn, SetUpdate
from .library import exercise_dict

router = APIRouter(prefix="/api", tags=["workouts"])


def session_volume(db: Session, session_id: int) -> float:
    rows = db.execute(
        select(WorkoutSet.weight, WorkoutSet.reps).where(
            WorkoutSet.session_id == session_id, WorkoutSet.completed.is_(True)
        )
    ).all()
    return round(sum(set_volume(w, r) for w, r in rows), 1)


def set_dict(s: WorkoutSet) -> dict:
    return {
        "id": s.id,
        "exercise_id": s.exercise_id,
        "set_number": s.set_number,
        "weight": s.weight,
        "reps": s.reps,
        "completed": s.completed,
        "volume": round(set_volume(s.weight, s.reps), 1),
        "est_1rm": estimate_1rm(s.weight, s.reps),
    }


def routine_dict(db: Session, routine: Routine, full: bool = True) -> dict:
    data = {
        "id": routine.id,
        "name": routine.name,
        "description": routine.description,
        "created_at": routine.created_at.isoformat() if routine.created_at else None,
    }
    if full:
        rows = db.execute(
            select(RoutineExercise, Exercise)
            .join(Exercise, Exercise.id == RoutineExercise.exercise_id)
            .where(RoutineExercise.routine_id == routine.id)
            .order_by(RoutineExercise.position, RoutineExercise.id)
        ).all()
        data["exercises"] = [
            {
                "id": re.id,
                "exercise_id": re.exercise_id,
                "exercise": exercise_dict(ex),
                "position": re.position,
                "target_sets": re.target_sets,
                "target_reps": re.target_reps,
                "rest_seconds": re.rest_seconds,
            }
            for re, ex in rows
        ]
    return data


def owned_routine(db: Session, user_id: int, routine_id: int) -> Routine:
    routine = db.get(Routine, routine_id)
    if not routine or routine.user_id != user_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Routine not found")
    return routine


def owned_session(db: Session, user_id: int, session_id: int) -> WorkoutSession:
    session = db.get(WorkoutSession, session_id)
    if not session or session.user_id != user_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workout not found")
    return session


def exercise_pr(db: Session, user_id: int, exercise_id: int) -> dict | None:
    rows = db.execute(
        select(WorkoutSet.weight, WorkoutSet.reps, WorkoutSet.session_id)
        .join(WorkoutSession, WorkoutSession.id == WorkoutSet.session_id)
        .where(
            WorkoutSession.user_id == user_id,
            WorkoutSet.exercise_id == exercise_id,
            WorkoutSet.completed.is_(True),
        )
    ).all()
    if not rows:
        return None
    best_weight = max(rows, key=lambda r: (r[0], r[1]))
    best_1rm = max(rows, key=lambda r: estimate_1rm(r[0], r[1]))
    best_reps = max(rows, key=lambda r: r[1])
    return {
        "max_weight": best_weight[0],
        "max_weight_reps": best_weight[1],
        "best_1rm": estimate_1rm(best_1rm[0], best_1rm[1]),
        "max_reps": best_reps[1],
        "max_reps_weight": best_reps[0],
    }


def previous_performance(db: Session, user_id: int, exercise_id: int, exclude_id: int) -> dict | None:
    row = db.execute(
        select(WorkoutSession.id, WorkoutSession.name, WorkoutSession.date)
        .join(WorkoutSet, WorkoutSet.session_id == WorkoutSession.id)
        .where(
            WorkoutSession.user_id == user_id,
            WorkoutSet.exercise_id == exercise_id,
            WorkoutSession.id != exclude_id,
            WorkoutSet.completed.is_(True),
        )
        .order_by(WorkoutSession.date.desc(), WorkoutSession.id.desc())
        .limit(1)
    ).first()
    if not row:
        return None
    sets = db.scalars(
        select(WorkoutSet)
        .where(WorkoutSet.session_id == row[0], WorkoutSet.exercise_id == exercise_id)
        .order_by(WorkoutSet.set_number, WorkoutSet.id)
    ).all()
    return {
        "session_id": row[0],
        "name": row[1],
        "date": row[2].isoformat(),
        "sets": [set_dict(s) for s in sets],
    }


def session_payload(db: Session, session: WorkoutSession, user_id: int) -> dict:
    sets = db.scalars(
        select(WorkoutSet)
        .where(WorkoutSet.session_id == session.id)
        .order_by(WorkoutSet.id)
    ).all()

    exercise_ids: list[int] = []
    for s in sets:
        if s.exercise_id not in exercise_ids:
            exercise_ids.append(s.exercise_id)

    targets: dict[int, RoutineExercise] = {}
    if session.routine_id:
        for re in db.scalars(
            select(RoutineExercise).where(RoutineExercise.routine_id == session.routine_id)
        ):
            targets[re.exercise_id] = re
            if re.exercise_id not in exercise_ids:
                exercise_ids.append(re.exercise_id)

    exercises = []
    for ex_id in exercise_ids:
        ex = db.get(Exercise, ex_id)
        if not ex:
            continue
        target = targets.get(ex_id)
        exercises.append(
            {
                "exercise": exercise_dict(ex),
                "sets": [set_dict(s) for s in sets if s.exercise_id == ex_id],
                "target": (
                    {
                        "sets": target.target_sets,
                        "reps": target.target_reps,
                        "rest_seconds": target.rest_seconds,
                    }
                    if target
                    else None
                ),
                "previous": previous_performance(db, user_id, ex_id, session.id),
                "pr": exercise_pr(db, user_id, ex_id),
            }
        )

    return {
        "id": session.id,
        "name": session.name,
        "date": session.date.isoformat(),
        "routine_id": session.routine_id,
        "note": session.note,
        "finished": session.finished_at is not None,
        "finished_at": session.finished_at.isoformat() if session.finished_at else None,
        "volume": session_volume(db, session.id),
        "set_count": len([s for s in sets if s.completed]),
        "exercises": exercises,
    }


# --- Routines -------------------------------------------------------------


@router.get("/routines")
def list_routines(user: User = Depends(current_user), db: Session = Depends(get_db)):
    routines = db.scalars(
        select(Routine).where(Routine.user_id == user.id).order_by(Routine.name)
    ).all()
    return [routine_dict(db, r, full=True) for r in routines]


@router.post("/routines", status_code=201)
def create_routine(
    payload: RoutineIn, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    routine = Routine(user_id=user.id, name=payload.name.strip(), description=payload.description)
    db.add(routine)
    db.flush()
    for position, item in enumerate(payload.exercises):
        if not db.get(Exercise, item.exercise_id):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Unknown exercise")
        db.add(
            RoutineExercise(
                routine_id=routine.id,
                exercise_id=item.exercise_id,
                position=position,
                target_sets=item.target_sets,
                target_reps=item.target_reps,
                rest_seconds=item.rest_seconds,
            )
        )
    db.commit()
    db.refresh(routine)
    return routine_dict(db, routine)


@router.put("/routines/{routine_id}")
def update_routine(
    routine_id: int,
    payload: RoutineIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    routine = owned_routine(db, user.id, routine_id)
    routine.name = payload.name.strip()
    routine.description = payload.description
    db.query(RoutineExercise).filter(RoutineExercise.routine_id == routine.id).delete()
    for position, item in enumerate(payload.exercises):
        if not db.get(Exercise, item.exercise_id):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Unknown exercise")
        db.add(
            RoutineExercise(
                routine_id=routine.id,
                exercise_id=item.exercise_id,
                position=position,
                target_sets=item.target_sets,
                target_reps=item.target_reps,
                rest_seconds=item.rest_seconds,
            )
        )
    db.commit()
    db.refresh(routine)
    return routine_dict(db, routine)


@router.delete("/routines/{routine_id}", status_code=204)
def delete_routine(
    routine_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    routine = owned_routine(db, user.id, routine_id)
    db.query(WorkoutSession).filter(
        WorkoutSession.routine_id == routine.id
    ).update({WorkoutSession.routine_id: None})
    db.delete(routine)
    db.commit()


# --- Sessions -------------------------------------------------------------


@router.get("/sessions")
def list_sessions(
    limit: int = Query(default=20, ge=1, le=100),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    sessions = db.scalars(
        select(WorkoutSession)
        .where(WorkoutSession.user_id == user.id)
        .order_by(WorkoutSession.date.desc(), WorkoutSession.id.desc())
        .limit(limit)
    ).all()
    result = []
    for s in sessions:
        sets = db.scalars(
            select(WorkoutSet).where(WorkoutSet.session_id == s.id)
        ).all()
        result.append(
            {
                "id": s.id,
                "name": s.name,
                "date": s.date.isoformat(),
                "finished": s.finished_at is not None,
                "volume": round(
                    sum(set_volume(x.weight, x.reps) for x in sets if x.completed), 1
                ),
                "sets": len([x for x in sets if x.completed]),
                "exercise_count": len({x.exercise_id for x in sets}),
            }
        )
    return result


@router.get("/sessions/active")
def active_session(user: User = Depends(current_user), db: Session = Depends(get_db)):
    session = db.scalar(
        select(WorkoutSession)
        .where(WorkoutSession.user_id == user.id, WorkoutSession.finished_at.is_(None))
        .order_by(WorkoutSession.id.desc())
        .limit(1)
    )
    # False, not null, when no workout is open: older app builds treated a null
    # body as "not the API" and showed a connection error. Every client checks
    # the answer for truthiness, so false means the same as null.
    return session_payload(db, session, user.id) if session else False


@router.post("/sessions", status_code=201)
def start_session(
    payload: SessionIn, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    existing = db.scalar(
        select(WorkoutSession).where(
            WorkoutSession.user_id == user.id, WorkoutSession.finished_at.is_(None)
        )
    )
    if existing:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "You already have an active workout. Finish or discard it first.",
        )

    routine = None
    if payload.routine_id is not None:
        routine = owned_routine(db, user.id, payload.routine_id)

    session = WorkoutSession(
        user_id=user.id,
        routine_id=routine.id if routine else None,
        name=(payload.name or (routine.name if routine else "Workout")).strip(),
        date=payload.date or date.today(),
    )
    db.add(session)
    db.commit()
    db.refresh(session)
    return session_payload(db, session, user.id)


@router.get("/sessions/{session_id}")
def get_session(
    session_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    session = owned_session(db, user.id, session_id)
    return session_payload(db, session, user.id)


@router.patch("/sessions/{session_id}")
def update_session(
    session_id: int,
    payload: SessionUpdate,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    session = owned_session(db, user.id, session_id)
    data = payload.model_dump(exclude_unset=True)
    if "name" in data and data["name"]:
        session.name = data["name"].strip()
    if "note" in data and data["note"] is not None:
        session.note = data["note"]
    if data.get("finished") is True and session.finished_at is None:
        session.finished_at = datetime.now(timezone.utc)
    if data.get("finished") is False:
        session.finished_at = None
    db.commit()
    db.refresh(session)
    return session_payload(db, session, user.id)


@router.delete("/sessions/{session_id}", status_code=204)
def delete_session(
    session_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    session = owned_session(db, user.id, session_id)
    db.delete(session)
    db.commit()


@router.post("/sessions/{session_id}/sets", status_code=201)
def add_set(
    session_id: int,
    payload: SetIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    session = owned_session(db, user.id, session_id)
    if session.finished_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "This workout is already finished")
    if not db.get(Exercise, payload.exercise_id):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Unknown exercise")

    existing = db.scalars(
        select(WorkoutSet).where(
            WorkoutSet.session_id == session.id, WorkoutSet.exercise_id == payload.exercise_id
        )
    ).all()
    set_number = payload.set_number or (len(existing) + 1)

    new_set = WorkoutSet(
        session_id=session.id,
        exercise_id=payload.exercise_id,
        set_number=set_number,
        weight=payload.weight,
        reps=payload.reps,
        completed=payload.completed,
    )
    db.add(new_set)
    db.commit()
    db.refresh(new_set)
    return set_dict(new_set)


@router.patch("/sets/{set_id}")
def update_set(
    set_id: int,
    payload: SetUpdate,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    s = db.get(WorkoutSet, set_id)
    if not s:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Set not found")
    session = owned_session(db, user.id, s.session_id)
    if session.finished_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "This workout is already finished")
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(s, field, value)
    db.commit()
    db.refresh(s)
    return set_dict(s)


@router.delete("/sets/{set_id}", status_code=204)
def delete_set(
    set_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    s = db.get(WorkoutSet, set_id)
    if not s:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Set not found")
    session = owned_session(db, user.id, s.session_id)
    if session.finished_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "This workout is already finished")
    db.delete(s)
    db.commit()


@router.get("/exercises/{exercise_id}/history")
def exercise_history(
    exercise_id: int,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    if not db.get(Exercise, exercise_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Exercise not found")
    sessions = db.execute(
        select(WorkoutSession.id, WorkoutSession.name, WorkoutSession.date)
        .join(WorkoutSet, WorkoutSet.session_id == WorkoutSession.id)
        .where(WorkoutSession.user_id == user.id, WorkoutSet.exercise_id == exercise_id)
        .group_by(WorkoutSession.id, WorkoutSession.name, WorkoutSession.date)
        .order_by(WorkoutSession.date.desc(), WorkoutSession.id.desc())
        .limit(30)
    ).all()
    history = []
    for sid, name, day in sessions:
        sets = db.scalars(
            select(WorkoutSet)
            .where(WorkoutSet.session_id == sid, WorkoutSet.exercise_id == exercise_id)
            .order_by(WorkoutSet.set_number, WorkoutSet.id)
        ).all()
        history.append(
            {
                "session_id": sid,
                "name": name,
                "date": day.isoformat(),
                "sets": [set_dict(s) for s in sets],
                "volume": round(sum(set_volume(s.weight, s.reps) for s in sets if s.completed), 1),
                "best_1rm": max((estimate_1rm(s.weight, s.reps) for s in sets), default=0),
            }
        )
    return {"pr": exercise_pr(db, user.id, exercise_id), "history": history}
