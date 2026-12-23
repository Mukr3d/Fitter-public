"""Energy and macronutrient calculations."""

from datetime import date

ACTIVITY_FACTORS = {
    "sedentary": 1.2,
    "light": 1.375,
    "moderate": 1.55,
    "active": 1.725,
    "very_active": 1.9,
}

GOAL_DELTAS = {
    "lose": -0.20,
    "cut": -0.20,
    "maintain": 0.0,
    "gain": 0.12,
    "bulk": 0.15,
}

GOAL_LABELS = {
    "lose": "Fat loss",
    "maintain": "Maintenance",
    "gain": "Muscle gain",
}


def age_from(dob: date | None) -> int | None:
    if not dob:
        return None
    today = date.today()
    return today.year - dob.year - ((today.month, today.day) < (dob.month, dob.day))


def bmr(gender: str, weight_kg: float, height_cm: float, age: int) -> float:
    base = 10 * weight_kg + 6.25 * height_cm - 5 * age
    if gender == "male":
        return base + 5
    if gender == "female":
        return base - 161
    return base - 78  # midpoint for unspecified


def targets(user, weight_kg: float | None) -> dict:
    """Return calculated + effective calorie and macro targets."""
    height = user.height_cm or 0
    age = age_from(user.dob)
    weight = weight_kg or 0

    if height and age is not None and weight:
        base = bmr(user.gender, weight, height, age)
    else:
        base = 0

    factor = ACTIVITY_FACTORS.get(user.activity_level, 1.55)
    tdee = round(base * factor) if base else 0
    goal_delta = GOAL_DELTAS.get(user.goal, 0.0)

    calculated_calories = round(tdee * (1 + goal_delta)) if tdee else 0
    protein = round(weight * (2.0 if user.goal in ("lose", "cut") else 1.8)) if weight else 0
    fat = round((calculated_calories * 0.27) / 9) if calculated_calories else 0
    carbs = (
        round(max(0, (calculated_calories - protein * 4 - fat * 9)) / 4)
        if calculated_calories
        else 0
    )

    bmi = round(weight / ((height / 100) ** 2), 1) if weight and height else None

    return {
        "bmr": round(base) if base else 0,
        "tdee": tdee,
        "bmi": bmi,
        "maintenance_calories": tdee,
        "calculated": {
            "calories": calculated_calories,
            "protein": protein,
            "carbs": carbs,
            "fat": fat,
        },
        "effective": {
            "calories": user.target_calories or calculated_calories,
            "protein": user.target_protein or protein,
            "carbs": user.target_carbs or carbs,
            "fat": user.target_fat or fat,
        },
        "goal": user.goal,
        "goal_label": GOAL_LABELS.get(user.goal, "Maintenance"),
        "activity_level": user.activity_level,
    }


def estimate_1rm(weight: float, reps: int) -> float:
    """Epley formula, guarded for bodyweight / high-rep edge cases."""
    if weight <= 0 or reps <= 0:
        return 0.0
    if reps == 1:
        return float(weight)
    return round(weight * (1 + reps / 30), 1)


def set_volume(weight: float, reps: int) -> float:
    return float(weight) * int(reps)
