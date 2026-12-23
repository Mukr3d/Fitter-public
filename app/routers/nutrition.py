from datetime import date, timedelta

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from sqlalchemy import desc, func, select
from sqlalchemy.orm import Session

from ..calc import targets as calc_targets
from ..deps import check_record_version, current_user, get_db, owner_only
from ..models import Food, FoodEntry, MealCategory, User, WeightEntry
from ..schemas import FoodEntryIn, FoodEntryUpdate, FoodIn, MealIn

router = APIRouter(prefix="/api", tags=["nutrition"])


def food_dict(food: Food) -> dict:
    return {
        "id": food.id,
        "name": food.name,
        "category": food.category,
        "calories": food.calories,
        "protein": food.protein,
        "carbs": food.carbs,
        "fat": food.fat,
        "serving_label": food.serving_label,
        "serving_grams": food.serving_grams,
        "is_liquid": food.is_liquid,
        "measure": food.measure or "weight",
        "custom": food.created_by is not None,
    }


def entry_dict(entry: FoodEntry, meal_name: str | None = None) -> dict:
    data = {
        "id": entry.id,
        "meal_id": entry.meal_id,
        "food_id": entry.food_id,
        "name": entry.name,
        "date": entry.date.isoformat(),
        "quantity": entry.quantity,
        "unit": entry.unit,
        "grams": round(entry.grams, 1),
        "calories": round(entry.calories, 1),
        "protein": round(entry.protein, 1),
        "carbs": round(entry.carbs, 1),
        "fat": round(entry.fat, 1),
        "version": entry.version or 1,
    }
    if meal_name is not None:
        data["meal_name"] = meal_name
    return data


def meal_exists(db: Session, user_id: int, meal_id: int) -> MealCategory | None:
    meal = db.get(MealCategory, meal_id)
    if not meal or meal.user_id != user_id:
        return None
    return meal


def compute_entry(food: Food, quantity: float, unit: str) -> dict:
    if unit not in ("g", "serving"):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Unit must be 'g' or 'serving'")
    grams = quantity if unit == "g" else quantity * food.serving_grams
    factor = grams / 100.0
    return {
        "grams": grams,
        "calories": food.calories * factor,
        "protein": food.protein * factor,
        "carbs": food.carbs * factor,
        "fat": food.fat * factor,
    }


def current_weight(db: Session, user_id: int) -> float | None:
    row = db.scalar(
        select(WeightEntry)
        .where(WeightEntry.user_id == user_id)
        .order_by(desc(WeightEntry.date))
        .limit(1)
    )
    return row.weight_kg if row else None


@router.get("/nutrition/targets")
def get_targets(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return calc_targets(user, current_weight(db, user.id))


@router.get("/meals")
def list_meals(user: User = Depends(current_user), db: Session = Depends(get_db)):
    meals = db.scalars(
        select(MealCategory)
        .where(MealCategory.user_id == user.id)
        .order_by(MealCategory.position, MealCategory.id)
    )
    return [{"id": m.id, "name": m.name} for m in meals]


@router.post("/meals", status_code=201)
def add_meal(payload: MealIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    name = payload.name.strip()
    duplicate = db.scalar(
        select(MealCategory).where(MealCategory.user_id == user.id, MealCategory.name == name)
    )
    if duplicate:
        raise HTTPException(status.HTTP_409_CONFLICT, "A meal with that name already exists")
    count = db.scalar(
        select(func.count()).select_from(MealCategory).where(MealCategory.user_id == user.id)
    )
    meal = MealCategory(user_id=user.id, name=name, position=count or 0)
    db.add(meal)
    db.commit()
    db.refresh(meal)
    return {"id": meal.id, "name": meal.name}


@router.put("/meals/{meal_id}")
def rename_meal(
    meal_id: int,
    payload: MealIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    meal = meal_exists(db, user.id, meal_id)
    if not meal:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Meal not found")
    meal.name = payload.name.strip()
    db.commit()
    return {"id": meal.id, "name": meal.name}


@router.delete("/meals/{meal_id}", status_code=204)
def delete_meal(
    meal_id: int,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    meal = meal_exists(db, user.id, meal_id)
    if not meal:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Meal not found")
    remaining = db.scalar(
        select(func.count()).select_from(MealCategory).where(MealCategory.user_id == user.id)
    )
    if (remaining or 0) <= 1:
        raise HTTPException(status.HTTP_409_CONFLICT, "Keep at least one meal category")
    db.delete(meal)
    db.commit()


@router.get("/foods")
def list_foods(
    q: str = Query(default="", max_length=100),
    limit: int = Query(default=30, ge=1, le=500),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    # The food library is shared: every user sees every food, including custom ones.
    stmt = select(Food)
    term = q.strip()
    if term:
        stmt = stmt.where(Food.name.ilike(f"%{term}%"))
    stmt = stmt.order_by(Food.name).limit(limit)
    return [food_dict(f) for f in db.scalars(stmt)]


@router.post("/foods", status_code=201)
def add_food(payload: FoodIn, user: User = Depends(owner_only), db: Session = Depends(get_db)):
    food = Food(**payload.model_dump(), created_by=user.id)
    db.add(food)
    db.commit()
    db.refresh(food)
    return food_dict(food)


@router.put("/foods/{food_id}")
def update_food(
    food_id: int,
    payload: FoodIn,
    user: User = Depends(owner_only),
    db: Session = Depends(get_db),
):
    food = db.get(Food, food_id)
    if not food:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Food not found")
    for field, value in payload.model_dump().items():
        setattr(food, field, value)
    db.commit()
    db.refresh(food)
    return food_dict(food)


@router.delete("/foods/{food_id}", status_code=204)
def delete_food(
    food_id: int,
    user: User = Depends(owner_only),
    db: Session = Depends(get_db),
):
    food = db.get(Food, food_id)
    if not food:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Food not found")
    db.delete(food)
    db.commit()


@router.get("/nutrition/day")
def day_log(
    day: date | None = None,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    day = day or date.today()
    meals = list(
        db.scalars(
            select(MealCategory)
            .where(MealCategory.user_id == user.id)
            .order_by(MealCategory.position, MealCategory.id)
        )
    )
    entries = list(
        db.scalars(
            select(FoodEntry)
            .where(FoodEntry.user_id == user.id, FoodEntry.date == day)
            .order_by(FoodEntry.id)
        )
    )

    totals = {"calories": 0.0, "protein": 0.0, "carbs": 0.0, "fat": 0.0}
    by_meal: dict[int, list] = {m.id: [] for m in meals}
    for entry in entries:
        by_meal.setdefault(entry.meal_id, []).append(entry_dict(entry))
        totals["calories"] += entry.calories
        totals["protein"] += entry.protein
        totals["carbs"] += entry.carbs
        totals["fat"] += entry.fat

    weight = current_weight(db, user.id)
    goal = calc_targets(user, weight)["effective"]

    return {
        "date": day.isoformat(),
        "targets": goal,
        "totals": {k: round(v, 1) for k, v in totals.items()},
        "remaining": {
            "calories": round(goal["calories"] - totals["calories"], 1),
            "protein": round(goal["protein"] - totals["protein"], 1),
            "carbs": round(goal["carbs"] - totals["carbs"], 1),
            "fat": round(goal["fat"] - totals["fat"], 1),
        },
        "meals": [
            {
                "id": m.id,
                "name": m.name,
                "entries": by_meal.get(m.id, []),
                "totals": {
                    "calories": round(sum(e["calories"] for e in by_meal.get(m.id, [])), 1),
                    "protein": round(sum(e["protein"] for e in by_meal.get(m.id, [])), 1),
                    "carbs": round(sum(e["carbs"] for e in by_meal.get(m.id, [])), 1),
                    "fat": round(sum(e["fat"] for e in by_meal.get(m.id, [])), 1),
                },
            }
            for m in meals
        ],
    }


@router.get("/nutrition/range")
def nutrition_range(
    start: date,
    end: date,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    if end < start:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "End date must be after start date")
    rows = db.execute(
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
    series = [
        {
            "date": r[0].isoformat(),
            "calories": round(r[1] or 0, 1),
            "protein": round(r[2] or 0, 1),
            "carbs": round(r[3] or 0, 1),
            "fat": round(r[4] or 0, 1),
        }
        for r in rows
    ]
    return {"start": start.isoformat(), "end": end.isoformat(), "series": series}


@router.post("/nutrition/entries", status_code=201)
def add_entry(
    payload: FoodEntryIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    food = db.get(Food, payload.food_id)
    if not food:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Food not found")
    if not meal_exists(db, user.id, payload.meal_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Meal not found")

    macros = compute_entry(food, payload.quantity, payload.unit)
    entry = FoodEntry(
        user_id=user.id,
        meal_id=payload.meal_id,
        food_id=food.id,
        name=food.name,
        date=payload.date,
        quantity=payload.quantity,
        unit=payload.unit,
        **macros,
    )
    db.add(entry)
    db.commit()
    db.refresh(entry)
    return entry_dict(entry)


@router.patch("/nutrition/entries/{entry_id}")
def update_entry(
    entry_id: int,
    payload: FoodEntryUpdate,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    x_record_version: str | None = Header(default=None, alias="X-Record-Version"),
):
    entry = db.get(FoodEntry, entry_id)
    if not entry or entry.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Entry not found")
    check_record_version(x_record_version, entry.version or 1, "food diary entry")

    data = payload.model_dump(exclude_unset=True)
    if "meal_id" in data and not meal_exists(db, user.id, data["meal_id"]):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Meal not found")

    quantity = data.get("quantity", entry.quantity)
    unit = data.get("unit", entry.unit)

    food = db.get(Food, entry.food_id) if entry.food_id else None
    if food:
        macros = compute_entry(food, quantity, unit)
        entry.grams = macros["grams"]
        entry.calories = macros["calories"]
        entry.protein = macros["protein"]
        entry.carbs = macros["carbs"]
        entry.fat = macros["fat"]
    entry.quantity = quantity
    entry.unit = unit
    if "meal_id" in data:
        entry.meal_id = data["meal_id"]
    if "date" in data:
        entry.date = data["date"]
    entry.version = (entry.version or 1) + 1
    db.commit()
    db.refresh(entry)
    return entry_dict(entry)


@router.delete("/nutrition/entries/{entry_id}", status_code=204)
def delete_entry(
    entry_id: int,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    x_record_version: str | None = Header(default=None, alias="X-Record-Version"),
):
    entry = db.get(FoodEntry, entry_id)
    if not entry or entry.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Entry not found")
    check_record_version(x_record_version, entry.version or 1, "food diary entry")
    db.delete(entry)
    db.commit()


@router.get("/nutrition/week")
def week_summary(user: User = Depends(current_user), db: Session = Depends(get_db)):
    today = date.today()
    start = today - timedelta(days=6)
    weights = current_weight(db, user.id)
    goal = calc_targets(user, weights)["effective"]
    rows = db.execute(
        select(FoodEntry.date, func.sum(FoodEntry.calories), func.sum(FoodEntry.protein))
        .where(FoodEntry.user_id == user.id, FoodEntry.date >= start, FoodEntry.date <= today)
        .group_by(FoodEntry.date)
    ).all()
    by_date = {r[0].isoformat(): {"calories": round(r[1] or 0), "protein": round(r[2] or 0)} for r in rows}
    days = []
    for offset in range(7):
        d = start + timedelta(days=offset)
        info = by_date.get(d.isoformat(), {"calories": 0, "protein": 0})
        days.append({"date": d.isoformat(), **info, "target": goal["calories"]})
    avg = round(sum(d["calories"] for d in days) / 7)
    return {"days": days, "average_calories": avg, "target": goal["calories"]}
