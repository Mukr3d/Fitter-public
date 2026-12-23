"""Download anatomy plates and exercise demonstration photos for the reference library.

Sources (downloaded once, then served from static/img, no hotlinking):

* Exercise photos: https://github.com/yuhonas/free-exercise-db — public domain
  (The Unlicense). Each exercise ships a start and an end frame.
* Muscle plates: Wikimedia Commons, OpenStax "Anatomy and Physiology",
  CC BY 4.0. Anterior/posterior views with the labels removed.

Run from the project root:  python scripts/fetch_exercise_images.py
"""

from __future__ import annotations

import json
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
IMG_DIR = ROOT / "static" / "img"
EX_DIR = IMG_DIR / "exercises"

EXERCISE_DB = "https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/dist/exercises.json"
EXERCISE_IMG = "https://raw.githubusercontent.com/yuhonas/free-exercise-db/main/exercises/{}/{}"
USER_AGENT = "Fitter/1.0 (self-hosted family fitness app)"

# Curated mapping: our exercise name -> free-exercise-db id.
MATCHES = {
    "Barbell Bench Press": "Barbell_Bench_Press_-_Medium_Grip",
    "Dumbbell Bench Press": "Dumbbell_Bench_Press",
    "Incline Dumbbell Press": "Incline_Dumbbell_Press",
    "Push-up": "Pushups",
    "Cable Fly": "Cable_Crossover",
    "Dumbbell Fly": "Dumbbell_Flyes",
    "Overhead Press": "Barbell_Shoulder_Press",
    "Dumbbell Shoulder Press": "Dumbbell_Shoulder_Press",
    "Lateral Raise": "Side_Lateral_Raise",
    "Rear Delt Fly": "Reverse_Flyes",
    "Face Pull": "Face_Pull",
    "Barbell Curl": "Barbell_Curl",
    "Dumbbell Bicep Curl": "Dumbbell_Bicep_Curl",
    "Hammer Curl": "Hammer_Curls",
    "Preacher Curl": "Preacher_Curl",
    "Cable Curl": "Standing_Biceps_Cable_Curl",
    "Triceps Pushdown": "Triceps_Pushdown",
    "Skull Crusher": "EZ-Bar_Skullcrusher",
    "Overhead Triceps Extension": "Cable_Rope_Overhead_Triceps_Extension",
    "Dips": "Dips_-_Triceps_Version",
    "Close-grip Bench Press": "Close-Grip_Barbell_Bench_Press",
    "Wrist Curl": "Palms-Up_Dumbbell_Wrist_Curl_Over_A_Bench",
    "Dead Hang": "One_Handed_Hang",
    "Barbell Deadlift": "Barbell_Deadlift",
    "Barbell Row": "Bent_Over_Barbell_Row",
    "Pull-up": "Pullups",
    "Lat Pulldown": "Wide-Grip_Lat_Pulldown",
    "Seated Cable Row": "Seated_Cable_Rows",
    "Single-arm Dumbbell Row": "One-Arm_Dumbbell_Row",
    "Face-pull Row": "Cable_Rope_Rear-Delt_Rows",
    "Barbell Shrug": "Barbell_Shrug",
    "Back Extension": "Hyperextensions_Back_Extensions",
    "Plank": "Plank",
    "Hanging Leg Raise": "Hanging_Leg_Raise",
    "Cable Crunch": "Cable_Crunch",
    "Ab Wheel Rollout": "Barbell_Ab_Rollout_-_On_Knees",
    "Side Plank": "Side_Bridge",
    "Russian Twist": "Russian_Twist",
    "Barbell Back Squat": "Barbell_Squat",
    "Front Squat": "Front_Barbell_Squat",
    "Leg Press": "Leg_Press",
    "Bulgarian Split Squat": "Split_Squat_with_Dumbbells",
    "Walking Lunge": "Barbell_Walking_Lunge",
    "Leg Extension": "Leg_Extensions",
    "Romanian Deadlift": "Romanian_Deadlift",
    "Leg Curl": "Lying_Leg_Curls",
    "Nordic Curl": "Floor_Glute-Ham_Raise",
    "Hip Thrust": "Barbell_Hip_Thrust",
    "Glute Bridge": "Butt_Lift_Bridge",
    "Cable Kickback": "One-Legged_Cable_Kickback",
    "Standing Calf Raise": "Standing_Calf_Raises",
    "Seated Calf Raise": "Seated_Calf_Raise",
    "Hip Adduction": "Thigh_Adductor",
    "Cable Hip Adduction": "Cable_Hip_Adduction",
    "Farmer's Carry": "Farmers_Walk",
    "Mountain Climber": "Mountain_Climbers",
}

ANATOMY = {
    "anatomy-front.png": "https://upload.wikimedia.org/wikipedia/commons/2/20/Muscles%3B_anterior_view%3B_unlabeled.png",
    "anatomy-back.png": "https://upload.wikimedia.org/wikipedia/commons/4/44/Muscles%3B_posterior_view%3B_unlabeled.png",
}


def slugify(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def fetch(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=45) as response:
        return response.read()


def grab(url: str, target: Path) -> str:
    if target.exists() and target.stat().st_size > 0:
        return "cached"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(fetch(url))
    return "downloaded"


def main() -> int:
    catalogue = json.loads(fetch(EXERCISE_DB))
    by_id = {item["id"]: item for item in catalogue}

    missing = sorted(set(MATCHES.values()) - set(by_id))
    if missing:
        print("Unknown free-exercise-db ids:", ", ".join(missing), file=sys.stderr)
        return 1

    EX_DIR.mkdir(parents=True, exist_ok=True)
    index: dict[str, dict] = {}
    jobs: list[tuple[str, Path]] = [
        (url, IMG_DIR / name) for name, url in ANATOMY.items()
    ]

    for our_name, db_id in MATCHES.items():
        entry = by_id[db_id]
        slug = slugify(our_name)
        images = []
        for frame, rel in enumerate(entry.get("images") or []):
            target = EX_DIR / slug / f"{frame}.jpg"
            jobs.append((EXERCISE_IMG.format(db_id, rel.split("/")[-1]), target))
            images.append(f"/img/exercises/{slug}/{frame}.jpg")
        index[slug] = {
            "name": our_name,
            "source": entry["name"],
            "sourceUrl": f"https://github.com/yuhonas/free-exercise-db/tree/main/exercises/{db_id}",
            "images": images,
        }

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda job: grab(*job), jobs))

    (EX_DIR / "index.json").write_text(
        json.dumps(
            {
                "license": "Exercise photos: free-exercise-db (public domain / The Unlicense). "
                "Anatomy plates: OpenStax Anatomy and Physiology via Wikimedia Commons (CC BY 4.0).",
                "exercises": index,
            },
            indent=1,
            sort_keys=True,
        )
        + "\n"
    )
    downloaded = sum(1 for r in results if r == "downloaded")
    print(f"{len(index)} exercises, {len(jobs)} images ({downloaded} downloaded, {len(jobs) - downloaded} cached)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
