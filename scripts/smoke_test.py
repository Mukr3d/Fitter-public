"""End-to-end smoke test against a running Fitter server.

Usage: python scripts/smoke_test.py [base_url] [owner_username] [owner_password]
"""

import json
import sys
import urllib.error
import urllib.request
from datetime import date
from http.cookiejar import CookieJar

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000"
USER = sys.argv[2] if len(sys.argv) > 2 else "admin"
PASSWORD = sys.argv[3] if len(sys.argv) > 3 else "your-password"

failures = []


class Client:
    def __init__(self):
        self.jar = CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def call(self, method, path, body=None, expect=200):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(
            BASE + path, data=data, method=method,
            headers={"Content-Type": "application/json"} if data else {},
        )
        try:
            with self.opener.open(req) as res:
                status, payload = res.status, res.read()
        except urllib.error.HTTPError as err:
            status, payload = err.code, err.read()
        parsed = json.loads(payload) if payload else None
        if status != expect:
            failures.append(f"{method} {path} -> {status} (expected {expect}): {parsed}")
        return parsed


def check(condition, message):
    if not condition:
        failures.append(message)


def main():
    owner = Client()
    me = owner.call("POST", "/api/auth/login", {"username": USER, "password": PASSWORD})
    check(me and me["is_owner"], "owner login failed")
    check(me["targets"]["effective"]["calories"] >= 0, "targets missing")

    today = date.today().isoformat()
    owner.call("POST", "/api/weights", {"date": today, "weight_kg": 82.5, "body_fat": 18}, expect=201)
    w = owner.call("GET", "/api/weights")
    check(len(w) >= 1 and w[0]["weight_kg"] == 82.5, "weight logging failed")

    owner.call("PUT", "/api/profile", {
        "full_name": "Test Owner", "dob": "1990-04-02", "gender": "male",
        "height_cm": 180, "goal": "lose", "activity_level": "moderate",
    })
    prof = owner.call("GET", "/api/profile")
    check(prof["targets"]["bmr"] > 1000, f"BMR looks wrong: {prof['targets']['bmr']}")
    check(prof["targets"]["effective"]["calories"] > 0, "calorie target not computed")
    check(prof["targets"]["bmi"] and prof["targets"]["bmi"] > 20, "BMI not computed")

    foods = owner.call("GET", "/api/foods?q=egg")
    check(len(foods) >= 1, "food search returned nothing")
    egg = foods[0]
    meals = owner.call("GET", "/api/meals")
    check(len(meals) == 4, "default meal categories missing")

    entry = owner.call("POST", "/api/nutrition/entries", {
        "meal_id": meals[0]["id"], "food_id": egg["id"], "date": today,
        "quantity": 2, "unit": "serving",
    }, expect=201)
    check(entry["calories"] > 0 and entry["grams"] > 0, "macro calculation looks wrong")
    check(entry["unit"] == "serving", "entry unit not stored")
    day = owner.call("GET", f"/api/nutrition/day?day={today}")
    check(day["totals"]["calories"] >= entry["calories"], "day totals do not include entry")
    check(any(e["name"] == egg["name"] for e in day["meals"][0]["entries"]), "entry not in meal")

    before = day["totals"]["calories"]
    owner.call("PATCH", f"/api/nutrition/entries/{entry['id']}", {"quantity": 1})
    day = owner.call("GET", f"/api/nutrition/day?day={today}")
    check(day["totals"]["calories"] < before, "entry update did not recalculate")

    custom = owner.call("POST", "/api/foods", {
        "name": "Test shake", "category": "Custom", "calories": 120, "protein": 20,
        "carbs": 5, "fat": 2, "serving_label": "1 scoop", "serving_grams": 30,
    }, expect=201)
    check(custom["name"] == "Test shake", "custom food creation failed")

    muscles = owner.call("GET", "/api/muscles")
    check(len(muscles) >= 15, "muscle groups missing")
    chest = owner.call("GET", "/api/exercises?muscle=chest")
    check(len(chest) >= 3, "chest exercises missing")
    bench = chest[0]
    owner.call("POST", f"/api/exercises/{bench['id']}/favorite")
    favs = owner.call("GET", "/api/exercises?favorites=true")
    check(any(e["id"] == bench["id"] for e in favs), "favorite toggle failed")

    check(len(chest) >= 2, "not enough chest exercises to build a routine")
    if len(chest) < 2:
        chest = chest * 2

    routine = owner.call("POST", "/api/routines", {
        "name": "Test push", "description": "smoke",
        "exercises": [
            {"exercise_id": bench["id"], "target_sets": 3, "target_reps": 10, "rest_seconds": 90},
            {"exercise_id": chest[1]["id"], "target_sets": 3, "target_reps": 12, "rest_seconds": 60},
        ],
    }, expect=201)
    check(len(routine["exercises"]) == 2, "routine exercise list wrong")

    session = owner.call("POST", "/api/sessions", {"routine_id": routine["id"]}, expect=201)
    check(not session["finished"], "new session should be open")
    for weight, reps in ((60, 10), (65, 8), (70, 6)):
        owner.call("POST", f"/api/sessions/{session['id']}/sets", {
            "exercise_id": bench["id"], "weight": weight, "reps": reps,
        }, expect=201)
    detail = owner.call("GET", f"/api/sessions/{session['id']}")
    first = detail["exercises"][0]
    check(len(first["sets"]) == 3, "sets not recorded")
    check(first["pr"]["best_1rm"] > 70, "PR 1RM not computed")
    check(first["previous"] is None, "first session should have no previous performance")

    owner.call("PATCH", f"/api/sessions/{session['id']}", {"finished": True})
    second = owner.call("POST", "/api/sessions", {"routine_id": routine["id"]}, expect=201)
    detail2 = owner.call("GET", f"/api/sessions/{second['id']}")
    prev = detail2["exercises"][0]["previous"]
    check(prev and len(prev["sets"]) == 3, "previous workout comparison missing")
    check(prev["sets"][0]["weight"] == 60, "previous set weights wrong")
    owner.call("POST", f"/api/sessions/{second['id']}/sets", {
        "exercise_id": bench["id"], "weight": 72.5, "reps": 6,
    }, expect=201)
    owner.call("PATCH", f"/api/sessions/{second['id']}", {"finished": True})

    start = date.today().replace(day=1).isoformat()
    stats = owner.call("GET", f"/api/stats?start={start}&end={today}")
    check(stats["workouts"]["count"] >= 2, "stats workout count wrong")
    check(stats["workouts"]["volume"] > 0, "stats volume missing")
    check(stats["weight"]["current"] == 82.5, "stats weight wrong")
    cal = owner.call("GET", f"/api/calendar?month={today[:7]}")
    check(len(cal["days"]) >= 1, "calendar has no activity")
    dash = owner.call("GET", "/api/dashboard")
    check(dash["totals"]["calories"] >= 0 and "week" in dash, "dashboard payload incomplete")

    # --- second user isolation ---
    family = Client()
    owner.call("POST", "/api/users", {
        "username": "smoketester", "password": "testpass123",
        "full_name": "Smoke Tester", "is_owner": False,
    }, expect=201)

    family.call("POST", "/api/auth/login", {"username": "smoketester", "password": "testpass123"})
    other_weights = family.call("GET", "/api/weights")
    check(other_weights == [], "second user can see owner's weight data")
    other_sessions = family.call("GET", "/api/sessions")
    check(other_sessions == [], "second user can see owner's workouts")
    other_day = family.call("GET", f"/api/nutrition/day?day={today}")
    check(other_day["totals"]["calories"] == 0, "second user sees owner's food log")
    family.call("GET", "/api/users", expect=403)

    # owner cannot read another user's private data by guessing ids
    owner.call("GET", f"/api/sessions/{session['id']}")
    family.call("GET", f"/api/sessions/{session['id']}", expect=404)
    family.call("PATCH", f"/api/nutrition/entries/{entry['id']}", {"quantity": 5}, expect=404)

    # cleanup test account
    users = owner.call("GET", "/api/users")
    for u in users:
        if u["username"] == "smoketester":
            owner.call("DELETE", f"/api/users/{u['id']}", expect=204)

    print("\n=== RESULTS ===")
    if failures:
        print(f"{len(failures)} FAILURE(S):")
        for f in failures:
            print(" -", f)
        sys.exit(1)
    print("All checks passed.")


if __name__ == "__main__":
    main()
