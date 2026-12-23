from calendar import monthrange
from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..calc import estimate_1rm, set_volume
from ..deps import current_user, get_db
from ..models import Exercise, FoodEntry, User, WeightEntry, WorkoutSession, WorkoutSet

router = APIRouter(prefix="/api", tags=["stats"])


def _duration_min(session: WorkoutSession) -> float:
    if not session.finished_at:
        return 0.0
    start, end = session.started_at, session.finished_at
    if start.tzinfo is None:
        start = start.replace(tzinfo=end.tzinfo)
    return max(0.0, (end - start).total_seconds() / 60)


@router.get("/stats")
def stats(
    start: date,
    end: date,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    if end < start:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "End date must be after start date")

    weights = db.scalars(
        select(WeightEntry)
        .where(WeightEntry.user_id == user.id, WeightEntry.date <= end)
        .order_by(WeightEntry.date)
    ).all()
    in_range = [w for w in weights if w.date >= start]
    first = in_range[0].weight_kg if in_range else (weights[-1].weight_kg if weights else None)
    current = in_range[-1].weight_kg if in_range else (weights[-1].weight_kg if weights else None)

    sessions = db.execute(
        select(WorkoutSession, func.coalesce(func.sum(WorkoutSet.weight * WorkoutSet.reps), 0))
        .outerjoin(
            WorkoutSet,
            (WorkoutSet.session_id == WorkoutSession.id) & (WorkoutSet.completed.is_(True)),
        )
        .where(
            WorkoutSession.user_id == user.id,
            WorkoutSession.date >= start,
            WorkoutSession.date <= end,
            WorkoutSession.finished_at.is_not(None),
        )
        .group_by(WorkoutSession.id)
        .order_by(WorkoutSession.date)
    ).all()

    total_volume = round(sum(v or 0 for _, v in sessions), 1)
    per_day: dict[str, float] = {}
    for s, v in sessions:
        per_day[s.date.isoformat()] = round(per_day.get(s.date.isoformat(), 0) + (v or 0), 1)

    set_rows = db.execute(
        select(WorkoutSet.reps, Exercise.muscle, Exercise.name, Exercise.id)
        .join(WorkoutSession, WorkoutSession.id == WorkoutSet.session_id)
        .join(Exercise, Exercise.id == WorkoutSet.exercise_id)
        .where(
            WorkoutSession.user_id == user.id,
            WorkoutSession.date >= start,
            WorkoutSession.date <= end,
            WorkoutSet.completed.is_(True),
        )
    ).all()
    total_sets = len(set_rows)
    total_reps = sum(r[0] for r in set_rows)
    muscles: dict[str, int] = {}
    for r in set_rows:
        muscles[r[1]] = muscles.get(r[1], 0) + 1

    nutrition_rows = db.execute(
        select(
            FoodEntry.date,
            func.sum(FoodEntry.calories),
            func.sum(FoodEntry.protein),
            func.sum(FoodEntry.carbs),
            func.sum(FoodEntry.fat),
        )
        .where(FoodEntry.user_id == user.id, FoodEntry.date >= start, FoodEntry.date <= end)
        .group_by(FoodEntry.date)
        .order_by(FoodEntry.date)
    ).all()

    nutrition_series = [
        {
            "date": r[0].isoformat(),
            "calories": round(r[1] or 0),
            "protein": round(r[2] or 0),
            "carbs": round(r[3] or 0),
            "fat": round(r[4] or 0),
        }
        for r in nutrition_rows
    ]
    days_logged = len(nutrition_series)
    period_days = max(1, (end - start).days + 1)

    # Personal records across all history
    prs = db.execute(
        select(
            Exercise.id,
            Exercise.name,
            func.max(WorkoutSet.weight),
        )
        .join(WorkoutSet, WorkoutSet.exercise_id == Exercise.id)
        .join(WorkoutSession, WorkoutSession.id == WorkoutSet.session_id)
        .where(WorkoutSession.user_id == user.id, WorkoutSet.completed.is_(True))
        .group_by(Exercise.id, Exercise.name)
    ).all()

    pr_rows = []
    for ex_id, ex_name, max_weight in prs:
        best_sets = db.execute(
            select(WorkoutSet.weight, WorkoutSet.reps, WorkoutSession.date)
            .join(WorkoutSession, WorkoutSession.id == WorkoutSet.session_id)
            .where(
                WorkoutSession.user_id == user.id,
                WorkoutSet.exercise_id == ex_id,
                WorkoutSet.completed.is_(True),
            )
        ).all()
        best = max(best_sets, key=lambda r: estimate_1rm(r[0], r[1])) if best_sets else None
        pr_rows.append(
            {
                "exercise_id": ex_id,
                "exercise": ex_name,
                "max_weight": max_weight,
                "est_1rm": estimate_1rm(best[0], best[1]) if best else None,
                "reps": best[1] if best else None,
                "date": best[2].isoformat() if best else None,
            }
        )
    pr_rows.sort(key=lambda p: p["est_1rm"] or 0, reverse=True)

    return {
        "range": {"start": start.isoformat(), "end": end.isoformat(), "days": period_days},
        "weight": {
            "series": [{"date": w.date.isoformat(), "weight": w.weight_kg} for w in in_range],
            "start": first,
            "current": current,
            "change": round((current or 0) - (first or 0), 1) if first and current else 0,
        },
        "workouts": {
            "count": len(sessions),
            "volume": total_volume,
            "sets": total_sets,
            "reps": total_reps,
            "avg_duration": round(
                sum(_duration_min(s) for s, _ in sessions) / len(sessions), 1
            )
            if sessions
            else 0,
            "per_day": [{"date": d, "volume": v} for d, v in sorted(per_day.items())],
            "muscles": sorted(
                [{"muscle": k, "sets": v} for k, v in muscles.items()],
                key=lambda m: m["sets"],
                reverse=True,
            ),
            "per_week": round(len(sessions) / (period_days / 7), 1),
        },
        "nutrition": {
            "days_logged": days_logged,
            "avg_calories": round(sum(n["calories"] for n in nutrition_series) / days_logged)
            if days_logged
            else 0,
            "avg_protein": round(sum(n["protein"] for n in nutrition_series) / days_logged)
            if days_logged
            else 0,
            "avg_carbs": round(sum(n["carbs"] for n in nutrition_series) / days_logged)
            if days_logged
            else 0,
            "avg_fat": round(sum(n["fat"] for n in nutrition_series) / days_logged)
            if days_logged
            else 0,
            "series": nutrition_series,
            "consistency": round(days_logged / period_days * 100),
        },
        "prs": pr_rows[:10],
    }


@router.get("/calendar")
def calendar(
    month: str = Query(pattern=r"^\d{4}-\d{2}$"),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    year, mon = (int(p) for p in month.split("-"))
    first = date(year, mon, 1)
    last = date(year, mon, monthrange(year, mon)[1])

    sessions = db.execute(
        select(WorkoutSession.date, WorkoutSession.id, WorkoutSession.name)
        .where(
            WorkoutSession.user_id == user.id,
            WorkoutSession.date >= first,
            WorkoutSession.date <= last,
        )
        .order_by(WorkoutSession.date)
    ).all()
    nutrition = dict(
        db.execute(
            select(FoodEntry.date, func.sum(FoodEntry.calories))
            .where(
                FoodEntry.user_id == user.id,
                FoodEntry.date >= first,
                FoodEntry.date <= last,
            )
            .group_by(FoodEntry.date)
        ).all()
    )
    weights = dict(
        db.execute(
            select(WeightEntry.date, WeightEntry.weight_kg).where(
                WeightEntry.user_id == user.id,
                WeightEntry.date >= first,
                WeightEntry.date <= last,
            )
        ).all()
    )

    days = {}
    for s_date, s_id, s_name in sessions:
        key = s_date.isoformat()
        days.setdefault(key, {"workouts": [], "calories": 0, "weight": None})
        days[key]["workouts"].append({"id": s_id, "name": s_name})
    for d, cals in nutrition.items():
        key = d.isoformat()
        days.setdefault(key, {"workouts": [], "calories": 0, "weight": None})
        days[key]["calories"] = round(cals or 0)
    for d, kg in weights.items():
        key = d.isoformat()
        days.setdefault(key, {"workouts": [], "calories": 0, "weight": None})
        days[key]["weight"] = kg

    return {
        "month": month,
        "first_weekday": first.weekday(),
        "days": [{"date": k, **v} for k, v in sorted(days.items())],
    }


@router.get("/dashboard")
def dashboard(user: User = Depends(current_user), db: Session = Depends(get_db)):
    today = date.today()
    from .nutrition import current_weight
    from ..calc import targets as calc_targets

    weight = current_weight(db, user.id)
    target = calc_targets(user, weight)

    totals = db.execute(
        select(
            func.sum(FoodEntry.calories),
            func.sum(FoodEntry.protein),
            func.sum(FoodEntry.carbs),
            func.sum(FoodEntry.fat),
        ).where(FoodEntry.user_id == user.id, FoodEntry.date == today)
    ).first()

    week_start = today - timedelta(days=6)
    week = db.execute(
        select(FoodEntry.date, func.sum(FoodEntry.calories))
        .where(FoodEntry.user_id == user.id, FoodEntry.date >= week_start, FoodEntry.date <= today)
        .group_by(FoodEntry.date)
    ).all()
    week_map = {r[0].isoformat(): round(r[1] or 0) for r in week}

    active = db.scalar(
        select(WorkoutSession).where(
            WorkoutSession.user_id == user.id, WorkoutSession.finished_at.is_(None)
        )
    )

    recent = db.execute(
        select(WorkoutSession, func.coalesce(func.sum(WorkoutSet.weight * WorkoutSet.reps), 0))
        .outerjoin(WorkoutSet, WorkoutSet.session_id == WorkoutSession.id)
        .where(WorkoutSession.user_id == user.id, WorkoutSession.finished_at.is_not(None))
        .group_by(WorkoutSession.id)
        .order_by(WorkoutSession.date.desc(), WorkoutSession.id.desc())
        .limit(4)
    ).all()

    weight_series = db.scalars(
        select(WeightEntry)
        .where(WeightEntry.user_id == user.id, WeightEntry.date >= today - timedelta(days=30))
        .order_by(WeightEntry.date)
    ).all()

    return {
        "date": today.isoformat(),
        "targets": target["effective"],
        "totals": {
            "calories": round(totals[0] or 0),
            "protein": round(totals[1] or 0),
            "carbs": round(totals[2] or 0),
            "fat": round(totals[3] or 0),
        },
        "week": [
            {"date": (week_start + timedelta(days=i)).isoformat(),
             "calories": week_map.get((week_start + timedelta(days=i)).isoformat(), 0)}
            for i in range(7)
        ],
        "weight": {
            "current": weight,
            "change_30d": round(weight_series[-1].weight_kg - weight_series[0].weight_kg, 1)
            if len(weight_series) > 1
            else 0,
            "series": [{"date": w.date.isoformat(), "weight": w.weight_kg} for w in weight_series],
        },
        "active_session": (
            {"id": active.id, "name": active.name, "date": active.date.isoformat()}
            if active
            else None
        ),
        "recent": [
            {
                "id": s.id,
                "name": s.name,
                "date": s.date.isoformat(),
                "volume": round(v or 0, 1),
            }
            for s, v in recent
        ],
    }
