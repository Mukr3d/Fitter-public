from __future__ import annotations

import datetime as dt
from typing import Literal

from pydantic import BaseModel, Field


class LoginIn(BaseModel):
    username: str
    password: str


class PasswordIn(BaseModel):
    current_password: str
    new_password: str = Field(min_length=8, max_length=128)


class ProfileIn(BaseModel):
    full_name: str | None = Field(default=None, max_length=120)
    dob: dt.date | None = None
    gender: str | None = None
    height_cm: float | None = Field(default=None, ge=50, le=260)
    goal: str | None = None
    activity_level: str | None = None
    target_calories: float | None = Field(default=None, ge=0, le=10000)
    target_protein: float | None = Field(default=None, ge=0, le=1000)
    target_carbs: float | None = Field(default=None, ge=0, le=2000)
    target_fat: float | None = Field(default=None, ge=0, le=1000)


class WeightIn(BaseModel):
    date: dt.date
    weight_kg: float = Field(gt=0, lt=500)
    body_fat: float | None = Field(default=None, ge=0, le=80)
    note: str | None = Field(default=None, max_length=200)


class FoodIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    category: str = Field(default="Other", max_length=40)
    calories: float = Field(ge=0, le=2000)
    protein: float = Field(default=0, ge=0, le=300)
    carbs: float = Field(default=0, ge=0, le=300)
    fat: float = Field(default=0, ge=0, le=300)
    serving_label: str = Field(default="100 g", max_length=60)
    serving_grams: float = Field(default=100, gt=0, le=5000)
    is_liquid: bool = False
    measure: Literal["weight", "piece"] = "weight"


class FoodEntryIn(BaseModel):
    meal_id: int
    food_id: int
    date: dt.date
    quantity: float = Field(gt=0, le=20000)
    unit: str = Field(default="g")


class FoodEntryUpdate(BaseModel):
    quantity: float | None = Field(default=None, gt=0, le=20000)
    unit: str | None = None
    meal_id: int | None = None
    date: dt.date | None = None


class MealIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)


class ExerciseIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    muscle: str = Field(max_length=30)
    secondary: str = Field(default="", max_length=200)
    equipment: str = Field(default="Bodyweight", max_length=60)
    difficulty: str = Field(default="Beginner", max_length=20)
    ex_type: str = Field(default="Compound", max_length=20)
    instructions: str = Field(default="", max_length=4000)


class RoutineExerciseIn(BaseModel):
    exercise_id: int
    target_sets: int = Field(default=3, ge=1, le=20)
    target_reps: int = Field(default=10, ge=1, le=100)
    rest_seconds: int = Field(default=90, ge=0, le=900)


class RoutineIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=1000)
    exercises: list[RoutineExerciseIn] = Field(default_factory=list)


class SessionIn(BaseModel):
    routine_id: int | None = None
    name: str | None = Field(default=None, max_length=120)
    date: dt.date | None = None


class SessionUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    note: str | None = Field(default=None, max_length=2000)
    finished: bool | None = None


class SetIn(BaseModel):
    exercise_id: int
    weight: float = Field(ge=0, le=1000)
    reps: int = Field(ge=0, le=500)
    set_number: int | None = Field(default=None, ge=1, le=50)
    completed: bool = True


class SetUpdate(BaseModel):
    weight: float | None = Field(default=None, ge=0, le=1000)
    reps: int | None = Field(default=None, ge=0, le=500)
    completed: bool | None = None
    set_number: int | None = Field(default=None, ge=1, le=50)


class UserIn(BaseModel):
    username: str = Field(min_length=3, max_length=40, pattern=r"^[a-zA-Z0-9_.-]+$")
    password: str = Field(min_length=8, max_length=128)
    full_name: str = Field(default="", max_length=120)
    is_owner: bool = False
