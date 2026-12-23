"""End-to-end checks for the offline write queue's server side.

Runs entirely inside a temporary family account that is deleted at the end, so
the owner's real data is never touched.
"""

import http.cookiejar
import json
import sys
import urllib.error
import urllib.request
from datetime import date

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000"
OWNER = (
    sys.argv[2] if len(sys.argv) > 2 else "admin",
    sys.argv[3] if len(sys.argv) > 3 else "your-password",
)
TEST_USER = ("offline-test", "test-pass-123")

failures = []


def check(name, condition, detail=""):
    status = "PASS" if condition else "FAIL"
    print(f"[{status}] {name}{(' — ' + str(detail)) if detail and not condition else ''}")
    if not condition:
        failures.append(name)


def client():
    jar = http.cookiejar.CookieJar()
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))


def call(opener, method, path, body=None, headers=None):
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(BASE + path, data=data, method=method)
    if data is not None:
        request.add_header("Content-Type", "application/json")
    for key, value in (headers or {}).items():
        request.add_header(key, value)
    try:
        with opener.open(request) as response:
            raw = response.read()
            return response.status, dict(response.headers), (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as err:
        raw = err.read()
        return err.code, dict(err.headers), (json.loads(raw) if raw else None)


owner = client()
status, _, me = call(owner, "POST", "/api/auth/login", {"username": OWNER[0], "password": OWNER[1]})
check("owner login", status == 200, status)
if status != 200:
    sys.exit(1)

# Fresh account so nothing here touches real data.
call(owner, "DELETE", "/api/users/offline-test-placeholder")  # no-op guard
_, _, users = call(owner, "GET", "/api/users")
for user in users or []:
    if user["username"] == TEST_USER[0]:
        call(owner, "DELETE", f"/api/users/{user['id']}")
status, _, created = call(
    owner,
    "POST",
    "/api/users",
    {"username": TEST_USER[0], "password": TEST_USER[1], "full_name": "Offline Test", "is_owner": False},
)
check("test account created", status == 201, status)

try:
    user = client()
    status, _, _ = call(user, "POST", "/api/auth/login", {"username": TEST_USER[0], "password": TEST_USER[1]})
    check("test login", status == 200, status)

    _, _, meals = call(user, "GET", "/api/meals")
    meal_id = meals[0]["id"]
    _, _, foods = call(user, "GET", "/api/foods?limit=1")
    food_id = foods[0]["id"]
    today = date.today().isoformat()

    # --- replaying the same queued write must not log the meal twice ---------
    payload = {"meal_id": meal_id, "food_id": food_id, "date": today, "quantity": 120, "unit": "g"}
    first_status, first_headers, first = call(
        user, "POST", "/api/nutrition/entries", payload, {"X-Client-Op-Id": "op-food-1"}
    )
    check("queued write applied", first_status == 201, first_status)

    again_status, again_headers, again = call(
        user, "POST", "/api/nutrition/entries", payload, {"X-Client-Op-Id": "op-food-1"}
    )
    check("replay returns the stored result", again_status == 201 and again["id"] == first["id"], again)
    check(
        "replay is flagged as a replay",
        again_headers.get("x-op-replay") == "1",
        again_headers.get("x-op-replay"),
    )

    _, _, day = call(user, "GET", f"/api/nutrition/day?day={today}")
    logged = [e for e in day["meals"][0]["entries"] if e["id"] == first["id"]]
    check("exactly one entry exists after the replay", len(logged) == 1, len(logged))
    check("new record starts at version 1", first["version"] == 1, first["version"])

    # --- an edit built on a stale version is refused -------------------------
    patch = {"quantity": 150, "unit": "g", "meal_id": meal_id}
    stale_status, _, stale_body = call(
        user, "PATCH", f"/api/nutrition/entries/{first['id']}", patch, {"X-Record-Version": "99"}
    )
    check("stale edit rejected with 409", stale_status == 409, (stale_status, stale_body))

    ok_status, _, updated = call(
        user,
        "PATCH",
        f"/api/nutrition/entries/{first['id']}",
        patch,
        {"X-Record-Version": str(first["version"])},
    )
    check("edit with the current version applies", ok_status == 200, (ok_status, updated))
    check("edit bumps the version", updated and updated["version"] == 2, updated and updated.get("version"))

    stale_delete, _, _ = call(
        user, "DELETE", f"/api/nutrition/entries/{first['id']}", None, {"X-Record-Version": "1"}
    )
    check("stale delete rejected with 409", stale_delete == 409, stale_delete)

    fresh_delete, _, _ = call(
        user, "DELETE", f"/api/nutrition/entries/{first['id']}", None, {"X-Record-Version": "2"}
    )
    check("delete with the current version applies", fresh_delete == 204, fresh_delete)

    # --- weigh-ins use the same rules ---------------------------------------
    w_status, _, weight = call(
        user,
        "POST",
        "/api/weights",
        {"date": today, "weight_kg": 70.5, "body_fat": 20.0, "note": "offline test"},
        {"X-Client-Op-Id": "op-weight-1"},
    )
    check("queued weigh-in applied", w_status == 201 and weight["version"] == 1, (w_status, weight))

    w_again_status, w_again_headers, w_again = call(
        user,
        "POST",
        "/api/weights",
        {"date": today, "weight_kg": 70.5, "body_fat": 20.0, "note": "offline test"},
        {"X-Client-Op-Id": "op-weight-1"},
    )
    check(
        "weigh-in replay is deduplicated",
        w_again_status == 201 and w_again["id"] == weight["id"] and w_again["version"] == 1,
        w_again,
    )

    w_stale, _, _ = call(
        user, "DELETE", f"/api/weights/{weight['id']}", None, {"X-Record-Version": "5"}
    )
    check("stale weigh-in delete rejected", w_stale == 409, w_stale)

    # A replay of a delete returns the stored 204 rather than a 404.
    delete_headers = {"X-Client-Op-Id": "op-weight-del", "X-Record-Version": str(weight["version"])}
    d1, _, _ = call(user, "DELETE", f"/api/weights/{weight['id']}", None, delete_headers)
    d2, d2_headers, _ = call(user, "DELETE", f"/api/weights/{weight['id']}", None, delete_headers)
    check("delete replay stays a 204", d1 == 204 and d2 == 204, (d1, d2))
    check("delete replay is flagged", d2_headers.get("x-op-replay") == "1", d2_headers.get("x-op-replay"))
finally:
    _, _, users = call(owner, "GET", "/api/users")
    for user in users or []:
        if user["username"] == TEST_USER[0]:
            status, _, _ = call(owner, "DELETE", f"/api/users/{user['id']}")
            check("test account removed", status == 204, status)

print()
print("FAILURES:", failures if failures else "none")
sys.exit(1 if failures else 0)
