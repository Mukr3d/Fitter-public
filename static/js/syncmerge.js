/* Table rules for local storage and two-way sync. Same order and rules as
 * app/sync.py on the server, so a phone and a server merge to the same result.
 */

export const TABLE_SPECS = [
  {
    name: "users",
    refs: {},
    columns: [
      "username", "password_hash", "full_name", "dob", "gender", "height_cm", "goal",
      "activity_level", "is_owner", "target_calories", "target_protein", "target_carbs",
      "target_fat", "created_at",
    ],
  },
  {
    name: "foods",
    refs: { created_by: ["users", "drop"] },
    columns: [
      "name", "category", "calories", "protein", "carbs", "fat", "serving_label",
      "serving_grams", "is_liquid", "measure", "created_by", "created_at",
    ],
  },
  {
    name: "exercises",
    refs: { created_by: ["users", "drop"] },
    columns: [
      "name", "muscle", "secondary", "equipment", "difficulty", "ex_type",
      "instructions", "image", "created_by", "created_at",
    ],
  },
  {
    name: "meal_categories",
    refs: { user_id: ["users", "drop"] },
    unique: ["user_id", "name"],
    alias_refs: { meal_id: "meal_categories" },
    columns: ["user_id", "name", "position"],
  },
  {
    name: "routines",
    refs: { user_id: ["users", "drop"] },
    columns: ["user_id", "name", "description", "created_at"],
  },
  {
    name: "weight_entries",
    refs: { user_id: ["users", "drop"] },
    unique: ["user_id", "date"],
    columns: ["user_id", "date", "weight_kg", "body_fat", "note", "version", "created_at"],
  },
  {
    name: "exercise_favorites",
    refs: { user_id: ["users", "drop"], exercise_id: ["exercises", "drop"] },
    unique: ["user_id", "exercise_id"],
    columns: ["user_id", "exercise_id"],
  },
  {
    name: "food_entries",
    refs: {
      user_id: ["users", "drop"],
      meal_id: ["meal_categories", "drop"],
      food_id: ["foods", "null"],
    },
    columns: [
      "user_id", "meal_id", "food_id", "name", "date", "quantity", "unit", "grams",
      "calories", "protein", "carbs", "fat", "version", "created_at",
    ],
  },
  {
    name: "routine_exercises",
    refs: { routine_id: ["routines", "drop"], exercise_id: ["exercises", "drop"] },
    columns: ["routine_id", "exercise_id", "position", "target_sets", "target_reps", "rest_seconds"],
  },
  {
    name: "workout_sessions",
    refs: { user_id: ["users", "drop"], routine_id: ["routines", "null"] },
    columns: ["user_id", "routine_id", "name", "date", "started_at", "finished_at", "note"],
  },
  {
    name: "workout_sets",
    refs: { session_id: ["workout_sessions", "drop"], exercise_id: ["exercises", "drop"] },
    columns: [
      "session_id", "exercise_id", "set_number", "weight", "reps", "completed", "created_at",
    ],
  },
];

export const SPEC_BY_NAME = Object.fromEntries(TABLE_SPECS.map((spec) => [spec.name, spec]));

export function nowIso(date = new Date()) {
  return date.toISOString();
}

/** A timestamp later than `previous`, even if the clock moved back a little. */
export function stampAfter(previous) {
  const now = Date.now();
  const prev = previous ? Date.parse(previous) : 0;
  const value = Number.isFinite(prev) && prev >= now ? prev + 1 : now;
  return new Date(value).toISOString();
}

export function canonical(rec) {
  const keys = Object.keys(rec).sort();
  const parts = keys.map((key) => `${JSON.stringify(key)}:${stableValue(rec[key])}`);
  return `{${parts.join(",")}}`;
}

function stableValue(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableValue(value[k])}`).join(",")}}`;
  }
  if (Array.isArray(value)) return `[${value.map(stableValue).join(",")}]`;
  if (value === undefined) return "null";
  return JSON.stringify(value);
}

function rank(rec) {
  return [rec.updated_at || "", canonical(rec)];
}

function compareRank(a, b) {
  const ra = rank(a);
  const rb = rank(b);
  if (ra[0] < rb[0]) return -1;
  if (ra[0] > rb[0]) return 1;
  if (ra[1] < rb[1]) return -1;
  if (ra[1] > rb[1]) return 1;
  return 0;
}

/** Combine two snapshots. Deterministic and symmetric: merge(a, b) == merge(b, a). */
export function mergeSnapshots(a, b) {
  const merged = {};
  for (const spec of TABLE_SPECS) {
    const name = spec.name;
    const byUid = new Map();
    for (const source of [a, b]) {
      for (const rec of (source.tables || {})[name] || []) {
        const uid = rec && rec.uid;
        if (!uid) continue;
        const current = byUid.get(uid);
        if (!current || compareRank(rec, current) > 0) byUid.set(uid, { ...rec });
      }
    }
    merged[name] = byUid;
  }

  const tombstones = new Map();
  for (const source of [a, b]) {
    for (const t of source.tombstones || []) {
      const key = `${t.table}\u0000${t.uid}`;
      const old = tombstones.get(key);
      if (!old || t.deleted_at > old.deleted_at) tombstones.set(key, { ...t });
    }
  }

  const alive = {};
  const aliases = {};
  for (const spec of TABLE_SPECS) alive[spec.name] = new Set();

  for (const spec of TABLE_SPECS) {
    const name = spec.name;
    const records = merged[name];

    for (const uid of Array.from(records.keys())) {
      const tomb = tombstones.get(`${name}\u0000${uid}`);
      if (!tomb) continue;
      if (tomb.deleted_at >= (records.get(uid).updated_at || "")) {
        records.delete(uid);
      } else {
        tombstones.delete(`${name}\u0000${uid}`);
      }
    }

    const survivors = new Map();
    for (const [uid, rec] of records) {
      let ok = true;
      for (const [col, rule] of Object.entries(spec.refs)) {
        const [target, mode] = rule;
        let value = rec[col];
        if (value === null || value === undefined) continue;
        if (aliases[target] && aliases[target].has(value)) {
          value = aliases[target].get(value);
          rec[col] = value;
        }
        if (alive[target].has(value)) continue;
        if (mode === "null") rec[col] = null;
        else {
          ok = false;
          break;
        }
      }
      if (ok) survivors.set(uid, rec);
    }

    let kept = survivors;
    if (spec.unique && spec.unique.length) {
      const groups = new Map();
      for (const [uid, rec] of survivors) {
        const key = JSON.stringify(spec.unique.map((col) => rec[col] ?? null));
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(rec);
      }
      const winners = new Map();
      const dropped = new Map();
      for (const group of groups.values()) {
        group.sort((x, y) => compareRank(y, x));
        const winner = group[0];
        winners.set(winner.uid, winner);
        for (let i = 1; i < group.length; i += 1) dropped.set(group[i].uid, winner.uid);
      }
      kept = winners;
      if (dropped.size) {
        if (!aliases[name]) aliases[name] = new Map();
        for (const [from, to] of dropped) aliases[name].set(from, to);
        for (const other of TABLE_SPECS) {
          for (const [col, target] of Object.entries(other.alias_refs || {})) {
            if (target !== name) continue;
            for (const rec of merged[other.name].values()) {
              if (dropped.has(rec[col])) rec[col] = dropped.get(rec[col]);
            }
          }
        }
      }
    }

    alive[name] = new Set(kept.keys());
    merged[name] = kept;
  }

  const tablesOut = {};
  for (const spec of TABLE_SPECS) {
    const map = merged[spec.name];
    tablesOut[spec.name] = Array.from(map.keys())
      .sort()
      .map((uid) => map.get(uid));
  }
  const tombstonesOut = Array.from(tombstones.values()).sort((x, y) => {
    if (x.table !== y.table) return x.table < y.table ? -1 : 1;
    if (x.uid !== y.uid) return x.uid < y.uid ? -1 : 1;
    return 0;
  });

  return { version: 1, generated_at: nowIso(), tables: tablesOut, tombstones: tombstonesOut };
}
