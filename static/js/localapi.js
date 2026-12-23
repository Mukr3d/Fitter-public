/* Local API for the installed app.
 *
 * The views call the same paths as on the server. Inside the app those calls
 * are answered from the phone's own database (localdb.js), so every screen and
 * every change works with no network at all. appsync.js copies changes to and
 * from the server when it is reachable.
 */

import * as db from "./localdb.js";
import * as config from "./config.js";
import * as appsync from "./appsync.js";
import { hashPassword, verifyPassword } from "./scrypt.js";
import { nowIso, stampAfter } from "./syncmerge.js";

export class LocalError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "LocalError";
    this.status = status;
  }
}

function fail(status, message) {
  throw new LocalError(message, status);
}

const MUSCLES = [
  ["chest", "Chest", "front"],
  ["shoulders", "Shoulders", "front"],
  ["biceps", "Biceps", "front"],
  ["forearms", "Forearms", "front"],
  ["abs", "Abs", "front"],
  ["obliques", "Obliques", "front"],
  ["quads", "Quadriceps", "front"],
  ["adductors", "Adductors", "front"],
  ["traps", "Traps", "back"],
  ["lats", "Lats", "back"],
  ["back", "Upper back", "back"],
  ["triceps", "Triceps", "back"],
  ["lower_back", "Lower back", "back"],
  ["glutes", "Glutes", "back"],
  ["hamstrings", "Hamstrings", "back"],
  ["calves", "Calves", "back"],
].map(([slug, name, region]) => ({ slug, name, region }));

const SESSION_KEY = "fitter.local.session";
const DEFAULT_MEALS = ["Breakfast", "Lunch", "Dinner", "Snacks"];

/* ---------- small utilities ---------- */

const pad = (n) => String(n).padStart(2, "0");
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function parseDate(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  return new Date(y, m - 1, d);
}
function addDays(iso, days) {
  const d = parseDate(iso);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function round1(value) {
  return Math.round((Number(value) || 0) * 10) / 10;
}
function round0(value) {
  return Math.round(Number(value) || 0);
}
function parseTime(value) {
  if (!value) return null;
  const text = String(value);
  const hasZone = /Z$|[+-]\d{2}:?\d{2}$/.test(text);
  const d = new Date(hasZone ? text : `${text}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}
function nowText() {
  return nowIso();
}
function randomToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/* ---------- session ---------- */

function readSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
  } catch {
    return null;
  }
}
function writeSession(value) {
  try {
    if (value) localStorage.setItem(SESSION_KEY, JSON.stringify(value));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}

function currentUser() {
  const session = readSession();
  const token = config.token();
  if (!session || !session.token || session.token !== token) fail(401, "Not authenticated");
  const user = db.rowByUid("users", session.uid);
  if (!user) fail(401, "Session expired");
  return user;
}

function requireOwner(user) {
  if (!user.is_owner) fail(403, "Owner access required");
  return user;
}

/* ---------- calculations (same as app/calc.py) ---------- */

const ACTIVITY_FACTORS = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
  very_active: 1.9,
};
const GOAL_DELTAS = { lose: -0.2, cut: -0.2, maintain: 0.0, gain: 0.12, bulk: 0.15 };
const GOAL_LABELS = { lose: "Fat loss", maintain: "Maintenance", gain: "Muscle gain" };

function ageFrom(dob) {
  if (!dob) return null;
  const d = parseDate(dob);
  const today = parseDate(todayISO());
  return (
    today.getFullYear() -
    d.getFullYear() -
    (today.getMonth() < d.getMonth() ||
    (today.getMonth() === d.getMonth() && today.getDate() < d.getDate())
      ? 1
      : 0)
  );
}

function bmrCalc(gender, weightKg, heightCm, age) {
  const base = 10 * weightKg + 6.25 * heightCm - 5 * age;
  if (gender === "male") return base + 5;
  if (gender === "female") return base - 161;
  return base - 78;
}

function calcTargets(user, weightKg) {
  const height = Number(user.height_cm) || 0;
  const age = ageFrom(user.dob);
  const weight = Number(weightKg) || 0;
  let base = 0;
  if (height && age !== null && weight) base = bmrCalc(user.gender, weight, height, age);
  const factor = ACTIVITY_FACTORS[user.activity_level] ?? 1.55;
  const tdee = base ? round0(base * factor) : 0;
  const goalDelta = GOAL_DELTAS[user.goal] ?? 0;
  const calculatedCalories = tdee ? round0(tdee * (1 + goalDelta)) : 0;
  const protein = weight ? round0(weight * (user.goal === "lose" || user.goal === "cut" ? 2.0 : 1.8)) : 0;
  const fat = calculatedCalories ? round0((calculatedCalories * 0.27) / 9) : 0;
  const carbs = calculatedCalories
    ? round0(Math.max(0, calculatedCalories - protein * 4 - fat * 9) / 4)
    : 0;
  const bmi = weight && height ? round1(weight / (height / 100) ** 2) : null;
  const calculated = { calories: calculatedCalories, protein, carbs, fat };
  return {
    bmr: base ? round0(base) : 0,
    tdee,
    bmi,
    maintenance_calories: tdee,
    calculated,
    effective: {
      calories: user.target_calories || calculatedCalories,
      protein: user.target_protein || protein,
      carbs: user.target_carbs || carbs,
      fat: user.target_fat || fat,
    },
    goal: user.goal,
    goal_label: GOAL_LABELS[user.goal] || "Maintenance",
    activity_level: user.activity_level,
  };
}

function estimate1rm(weight, reps) {
  if (weight <= 0 || reps <= 0) return 0;
  if (reps === 1) return Number(weight);
  return round1(weight * (1 + reps / 30));
}

/* ---------- row helpers ---------- */

function userMeals(userUid) {
  return db
    .rows("meal_categories")
    .filter((m) => m.user_id === userUid)
    .sort((a, b) => (a.position || 0) - (b.position || 0) || a.id - b.id);
}

function userWeights(userUid) {
  return db
    .rows("weight_entries")
    .filter((w) => w.user_id === userUid)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id));
}

function latestWeight(userUid) {
  return userWeights(userUid)[0] || null;
}

function currentWeightKg(userUid) {
  const row = latestWeight(userUid);
  return row ? row.weight_kg : null;
}

function weightDict(entry) {
  return {
    id: entry.id,
    date: entry.date,
    weight_kg: entry.weight_kg,
    body_fat: entry.body_fat,
    note: entry.note,
    version: entry.version || 1,
  };
}

function userPayload(user) {
  const weight = latestWeight(user.uid);
  const weightKg = weight ? weight.weight_kg : null;
  return {
    id: user.id,
    username: user.username,
    full_name: user.full_name || "",
    dob: user.dob || null,
    gender: user.gender,
    height_cm: user.height_cm,
    goal: user.goal,
    activity_level: user.activity_level,
    is_owner: Boolean(user.is_owner),
    current_weight: weightKg,
    current_weight_date: weight ? weight.date : null,
    overrides: {
      calories: user.target_calories,
      protein: user.target_protein,
      carbs: user.target_carbs,
      fat: user.target_fat,
    },
    targets: calcTargets(user, weightKg),
  };
}

function exerciseDict(ex, favorite = false) {
  return {
    id: ex.id,
    name: ex.name,
    muscle: ex.muscle,
    secondary: String(ex.secondary || "")
      .split(",")
      .filter(Boolean),
    equipment: ex.equipment,
    difficulty: ex.difficulty,
    type: ex.ex_type,
    instructions: ex.instructions || "",
    image: ex.image ? `/media/exercises/${ex.image}` : null,
    favorite,
    custom: ex.created_by !== null && ex.created_by !== undefined,
  };
}

function exerciseVisible(ex, user) {
  return !ex.created_by || ex.created_by === user.uid;
}

function foodDict(food) {
  return {
    id: food.id,
    name: food.name,
    category: food.category,
    calories: food.calories,
    protein: food.protein,
    carbs: food.carbs,
    fat: food.fat,
    serving_label: food.serving_label,
    serving_grams: food.serving_grams,
    is_liquid: Boolean(food.is_liquid),
    measure: food.measure || "weight",
    custom: food.created_by !== null && food.created_by !== undefined,
  };
}

function entryDict(entry) {
  return {
    id: entry.id,
    meal_id: db.idForUid("meal_categories", entry.meal_id),
    food_id: db.idForUid("foods", entry.food_id),
    name: entry.name,
    date: entry.date,
    quantity: entry.quantity,
    unit: entry.unit,
    grams: round1(entry.grams),
    calories: round1(entry.calories),
    protein: round1(entry.protein),
    carbs: round1(entry.carbs),
    fat: round1(entry.fat),
    version: entry.version || 1,
  };
}

function setDict(s) {
  return {
    id: s.id,
    exercise_id: db.idForUid("exercises", s.exercise_id),
    set_number: s.set_number,
    weight: s.weight,
    reps: s.reps,
    completed: Boolean(s.completed),
    volume: round1((s.weight || 0) * (s.reps || 0)),
    est_1rm: estimate1rm(s.weight, s.reps),
  };
}

function setsForSession(sessionUid) {
  return db
    .rows("workout_sets")
    .filter((s) => s.session_id === sessionUid)
    .sort((a, b) => {
      const ta = Date.parse(a.created_at || "") || 0;
      const tb = Date.parse(b.created_at || "") || 0;
      return ta - tb || a.id - b.id;
    });
}

function sessionVolume(sessionUid) {
  return round1(
    setsForSession(sessionUid)
      .filter((s) => s.completed)
      .reduce((sum, s) => sum + (s.weight || 0) * (s.reps || 0), 0)
  );
}

function ownedSession(user, sessionId) {
  const session = db.rowById("workout_sessions", sessionId);
  if (!session || session.user_id !== user.uid) fail(404, "Workout not found");
  return session;
}

function ownedRoutine(user, routineId) {
  const routine = db.rowById("routines", routineId);
  if (!routine || routine.user_id !== user.uid) fail(404, "Routine not found");
  return routine;
}

function exercisePr(userUid, exerciseUid) {
  const sessionsById = new Map(
    db.rows("workout_sessions").filter((s) => s.user_id === userUid).map((s) => [s.uid, s])
  );
  const rows = db
    .rows("workout_sets")
    .filter((s) => s.exercise_id === exerciseUid && s.completed && sessionsById.has(s.session_id));
  if (!rows.length) return null;
  let bestWeight = rows[0];
  let best1rm = rows[0];
  let bestReps = rows[0];
  for (const row of rows) {
    if (
      row.weight > bestWeight.weight ||
      (row.weight === bestWeight.weight && row.reps > bestWeight.reps)
    ) {
      bestWeight = row;
    }
    if (estimate1rm(row.weight, row.reps) > estimate1rm(best1rm.weight, best1rm.reps)) {
      best1rm = row;
    }
    if (row.reps > bestReps.reps) bestReps = row;
  }
  return {
    max_weight: bestWeight.weight,
    max_weight_reps: bestWeight.reps,
    best_1rm: estimate1rm(best1rm.weight, best1rm.reps),
    max_reps: bestReps.reps,
    max_reps_weight: bestReps.weight,
  };
}

function previousPerformance(userUid, exerciseUid, excludeSessionUid) {
  const sessions = db
    .rows("workout_sessions")
    .filter((s) => s.user_id === userUid && s.uid !== excludeSessionUid)
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return b.id - a.id;
    });
  for (const session of sessions) {
    const sets = setsForSession(session.uid).filter(
      (s) => s.exercise_id === exerciseUid && s.completed
    );
    if (!sets.length) continue;
    const allSets = setsForSession(session.uid)
      .filter((s) => s.exercise_id === exerciseUid)
      .sort((a, b) => (a.set_number || 0) - (b.set_number || 0) || a.id - b.id);
    return {
      session_id: session.id,
      name: session.name,
      date: session.date,
      sets: allSets.map(setDict),
    };
  }
  return null;
}

function sessionPayload(session, userUid) {
  const sets = setsForSession(session.uid);
  const exerciseUids = [];
  for (const s of sets) {
    if (s.exercise_id && !exerciseUids.includes(s.exercise_id)) exerciseUids.push(s.exercise_id);
  }
  const targets = new Map();
  if (session.routine_id) {
    for (const re of db
      .rows("routine_exercises")
      .filter((r) => r.routine_id === session.routine_id)) {
      targets.set(re.exercise_id, re);
      if (!exerciseUids.includes(re.exercise_id)) exerciseUids.push(re.exercise_id);
    }
  }
  const exercises = [];
  for (const exUid of exerciseUids) {
    const ex = db.rowByUid("exercises", exUid);
    if (!ex) continue;
    const target = targets.get(exUid);
    exercises.push({
      exercise: exerciseDict(ex),
      sets: sets.filter((s) => s.exercise_id === exUid).map(setDict),
      target: target
        ? {
            sets: target.target_sets,
            reps: target.target_reps,
            rest_seconds: target.rest_seconds,
          }
        : null,
      previous: previousPerformance(userUid, exUid, session.uid),
      pr: exercisePr(userUid, exUid),
    });
  }
  return {
    id: session.id,
    name: session.name,
    date: session.date,
    routine_id: db.idForUid("routines", session.routine_id),
    note: session.note || "",
    finished: session.finished_at !== null && session.finished_at !== undefined,
    finished_at: session.finished_at || null,
    volume: sessionVolume(session.uid),
    set_count: sets.filter((s) => s.completed).length,
    exercises,
  };
}

function routineDict(routine) {
  const items = db
    .rows("routine_exercises")
    .filter((r) => r.routine_id === routine.uid)
    .sort((a, b) => (a.position || 0) - (b.position || 0) || a.id - b.id);
  const exercises = [];
  for (const re of items) {
    const ex = db.rowByUid("exercises", re.exercise_id);
    if (!ex) continue;
    exercises.push({
      id: re.id,
      exercise_id: ex.id,
      exercise: exerciseDict(ex),
      position: re.position,
      target_sets: re.target_sets,
      target_reps: re.target_reps,
      rest_seconds: re.rest_seconds,
    });
  }
  return {
    id: routine.id,
    name: routine.name,
    description: routine.description || "",
    created_at: routine.created_at || null,
    exercises,
  };
}

function computeEntry(food, quantity, unit) {
  if (unit !== "g" && unit !== "serving") fail(422, "Unit must be 'g' or 'serving'");
  const grams = unit === "g" ? quantity : quantity * food.serving_grams;
  const factor = grams / 100;
  return {
    grams,
    calories: food.calories * factor,
    protein: food.protein * factor,
    carbs: food.carbs * factor,
    fat: food.fat * factor,
  };
}

function checkVersion(ifVersion, current, what) {
  if (ifVersion === undefined || ifVersion === null || ifVersion === "") return;
  if (Number(ifVersion) !== Number(current || 1)) {
    fail(409, `This ${what} changed on another device. Reload it and try again.`);
  }
}

function requireUsername(username) {
  const value = String(username || "").trim().toLowerCase();
  if (value.length < 3 || value.length > 40 || !/^[a-zA-Z0-9_.-]+$/.test(value)) {
    fail(422, "Username must be 3-40 letters, numbers, dot, dash or underscore");
  }
  return value;
}

function createDefaultMeals(userUid) {
  return Promise.all(
    DEFAULT_MEALS.map((name, index) =>
      db.createRow("meal_categories", { user_id: userUid, name, position: index })
    )
  );
}

/* ---------- auth ---------- */

async function login(body) {
  const username = String(body.username || "").trim().toLowerCase();
  const password = String(body.password || "");
  let user = db.rows("users").find((u) => u.username === username);

  if (user && verifyPassword(password, user.password_hash)) {
    const token = randomToken();
    writeSession({ token, uid: user.uid });
    config.setToken(token);
    return { ...userPayload(user), token };
  }
  if (user && navigator.onLine === false) {
    fail(401, "Incorrect username or password");
  }

  // First sign-in on this device (or the password was changed elsewhere):
  // ask the server, then pull the data this account needs.
  if (!config.serverUrl()) {
    fail(401, "Incorrect username or password");
  }
  let res;
  try {
    res = await fetch(`${config.serverUrl()}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Fitter-Client": "app" },
      body: JSON.stringify({ username, password }),
    });
  } catch {
    if (user) fail(401, "Incorrect username or password");
    fail(
      0,
      "You are offline and this account is not saved on this device yet. Sign in once with a connection."
    );
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    fail(res.status, (data && data.detail) || "Incorrect username or password");
  }
  const result = await appsync.syncNow({ force: true });
  if (result && result.error) {
    fail(0, `Sign in worked, but sync failed: ${result.error}`);
  }
  user = db.rows("users").find((u) => u.username === username);
  if (!user) {
    fail(500, "Signed in, but your account data is not on this device. Check the sync code in Settings.");
  }
  if (!verifyPassword(password, user.password_hash)) {
    fail(401, "Incorrect username or password");
  }
  const token = randomToken();
  writeSession({ token, uid: user.uid });
  config.setToken(token);
  return { ...userPayload(user), token };
}

/* ---------- route handlers ---------- */

const routes = [];
function route(method, pattern, handler) {
  routes.push({ method, pattern, handler });
}

route("POST", /^\/auth\/login$/, async (_m, _p, opts) => login(opts.body || {}));

route("POST", /^\/auth\/logout$/, async () => {
  writeSession(null);
  return { ok: true };
});

route("GET", /^\/auth\/me$/, async () => userPayload(currentUser()));

route("POST", /^\/auth\/password$/, async (_m, _p, opts) => {
  const user = currentUser();
  const body = opts.body || {};
  if (!verifyPassword(body.current_password || "", user.password_hash)) {
    fail(400, "Current password is incorrect");
  }
  if (String(body.new_password || "").length < 8) {
    fail(400, "New password must be at least 8 characters");
  }
  await db.updateRow(user, "users", { password_hash: hashPassword(body.new_password) });
  return { ok: true, message: "Password updated. Please sign in again." };
});

/* ----- users ----- */

route("GET", /^\/users$/, async () => {
  requireOwner(currentUser());
  return db
    .rows("users")
    .sort((a, b) => a.id - b.id)
    .map((u) => ({
      id: u.id,
      username: u.username,
      full_name: u.full_name || "",
      is_owner: Boolean(u.is_owner),
      created_at: u.created_at || null,
    }));
});

route("POST", /^\/users$/, async (_m, _p, opts) => {
  requireOwner(currentUser());
  const body = opts.body || {};
  const username = requireUsername(body.username);
  const password = String(body.password || "");
  if (password.length < 8) fail(422, "Password must be at least 8 characters");
  if (db.rows("users").some((u) => u.username === username)) {
    fail(409, "That username is already taken");
  }
  const user = await db.createRow("users", {
    username,
    password_hash: hashPassword(password),
    full_name: String(body.full_name || "").trim(),
    is_owner: Boolean(body.is_owner),
    goal: "maintain",
    activity_level: "moderate",
    gender: "male",
    dob: null,
    height_cm: null,
    target_calories: null,
    target_protein: null,
    target_carbs: null,
    target_fat: null,
    created_at: nowText(),
  });
  await createDefaultMeals(user.uid);
  return { id: user.id, username: user.username, full_name: user.full_name, is_owner: Boolean(user.is_owner) };
});

route("POST", /^\/users\/(\d+)\/password$/, async (_m, m, opts) => {
  requireOwner(currentUser());
  const password = String((opts.body || {}).password || "");
  if (password.length < 8) fail(422, "Password must be at least 8 characters");
  const user = db.rowById("users", m[1]);
  if (!user) fail(404, "User not found");
  await db.updateRow(user, "users", { password_hash: hashPassword(password) });
  return { ok: true };
});

route("DELETE", /^\/users\/(\d+)$/, async (_m, m) => {
  const owner = requireOwner(currentUser());
  const user = db.rowById("users", m[1]);
  if (!user) fail(404, "User not found");
  if (user.uid === owner.uid) fail(400, "You cannot delete your own account");
  const remainingOwners = db
    .rows("users")
    .filter((u) => u.is_owner && u.uid !== user.uid).length;
  if (user.is_owner && !remainingOwners) fail(400, "Keep at least one owner account");
  await db.deleteRow("users", user);
  return null;
});

/* ----- profile ----- */

route("GET", /^\/profile$/, async () => {
  const user = currentUser();
  const payload = userPayload(user);
  payload.weights = userWeights(user.uid).slice(0, 60).map(weightDict);
  return payload;
});

route("PUT", /^\/profile$/, async (_m, _p, opts) => {
  const user = currentUser();
  const body = opts.body || {};
  const updates = {};
  if ("gender" in body) {
    if (!["male", "female", "other"].includes(body.gender)) fail(422, "Invalid gender");
    updates.gender = body.gender;
  }
  if ("goal" in body) {
    if (!["lose", "maintain", "gain"].includes(body.goal)) fail(422, "Invalid goal");
    updates.goal = body.goal;
  }
  if ("activity_level" in body) {
    if (!["sedentary", "light", "moderate", "active", "very_active"].includes(body.activity_level)) {
      fail(422, "Invalid activity level");
    }
    updates.activity_level = body.activity_level;
  }
  const textFields = ["full_name", "dob"];
  for (const key of textFields) {
    if (key in body) updates[key] = typeof body[key] === "string" ? body[key].trim() : body[key];
  }
  const numberFields = [
    "height_cm", "target_calories", "target_protein", "target_carbs", "target_fat",
  ];
  for (const key of numberFields) {
    if (key in body) updates[key] = body[key];
  }
  await db.updateRow(user, "users", updates);
  return userPayload(user);
});

route("GET", /^\/weights$/, async () => {
  const user = currentUser();
  return userWeights(user.uid).slice(0, 500).map(weightDict);
});

route("POST", /^\/weights$/, async (_m, _p, opts) => {
  const user = currentUser();
  const body = opts.body || {};
  const day = String(body.date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) fail(422, "Enter a valid date");
  if (day > todayISO()) fail(422, "Date cannot be in the future");
  const weight = Number(body.weight_kg);
  if (!(weight > 0 && weight < 500)) fail(422, "Enter a valid weight");
  const existing = db
    .rows("weight_entries")
    .find((w) => w.user_id === user.uid && w.date === day);
  if (existing) {
    await db.updateRow(existing, "weight_entries", {
      weight_kg: weight,
      body_fat: body.body_fat ?? null,
      note: body.note ?? null,
      version: (existing.version || 1) + 1,
    });
    return weightDict(existing);
  }
  const row = await db.createRow("weight_entries", {
    user_id: user.uid,
    date: day,
    weight_kg: weight,
    body_fat: body.body_fat ?? null,
    note: body.note ?? null,
    version: 1,
    created_at: nowText(),
  });
  return weightDict(row);
});

route("DELETE", /^\/weights\/(\d+)$/, async (_m, m, opts) => {
  const user = currentUser();
  const entry = db.rowById("weight_entries", m[1]);
  if (!entry || entry.user_id !== user.uid) fail(404, "Weight entry not found");
  checkVersion(opts.ifVersion, entry.version, "weigh-in");
  await db.deleteRow("weight_entries", entry);
  return null;
});

/* ----- library ----- */

route("GET", /^\/muscles$/, async () => MUSCLES);

function favoriteExerciseUids(userUid) {
  return new Set(
    db
      .rows("exercise_favorites")
      .filter((f) => f.user_id === userUid && !f.deleted)
      .map((f) => f.exercise_id)
  );
}

route("GET", /^\/exercises$/, async (_m, _p, opts) => {
  const user = currentUser();
  const query = opts.query;
  const muscle = query.get("muscle");
  const q = (query.get("q") || "").trim().toLowerCase();
  const equipment = query.get("equipment");
  const favoritesOnly = query.get("favorites") === "true";
  const favoriteIds = favoriteExerciseUids(user.uid);
  let list = db.rows("exercises").filter((ex) => exerciseVisible(ex, user));
  if (muscle) {
    list = list.filter(
      (ex) =>
        ex.muscle === muscle ||
        String(ex.secondary || "").toLowerCase().includes(muscle.toLowerCase())
    );
  }
  if (q) list = list.filter((ex) => String(ex.name || "").toLowerCase().includes(q));
  if (equipment) list = list.filter((ex) => ex.equipment === equipment);
  list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (favoritesOnly) list = list.filter((ex) => favoriteIds.has(ex.uid));
  return list.map((ex) => exerciseDict(ex, favoriteIds.has(ex.uid)));
});

route("POST", /^\/exercises$/, async (_m, _p, opts) => {
  const user = currentUser();
  const body = opts.body || {};
  if (!MUSCLES.some((m) => m.slug === body.muscle)) fail(422, "Unknown muscle group");
  if (!String(body.name || "").trim()) fail(422, "Enter an exercise name");
  const ex = await db.createRow("exercises", {
    name: String(body.name).trim(),
    muscle: body.muscle,
    secondary: body.secondary || "",
    equipment: body.equipment || "Bodyweight",
    difficulty: body.difficulty || "Beginner",
    ex_type: body.ex_type || "Compound",
    instructions: body.instructions || "",
    image: null,
    created_by: user.uid,
    created_at: nowText(),
  });
  return exerciseDict(ex);
});

route("GET", /^\/exercises\/(\d+)$/, async (_m, m) => {
  const user = currentUser();
  const ex = db.rowById("exercises", m[1]);
  if (!ex || !exerciseVisible(ex, user)) fail(404, "Exercise not found");
  const favorite = db
    .rows("exercise_favorites")
    .some((f) => f.user_id === user.uid && f.exercise_id === ex.uid);
  const data = exerciseDict(ex, favorite);
  const group = MUSCLES.find((g) => g.slug === ex.muscle);
  data.muscle_name = group ? group.name : null;
  return data;
});

route("PUT", /^\/exercises\/(\d+)$/, async (_m, m, opts) => {
  const user = currentUser();
  const ex = db.rowById("exercises", m[1]);
  if (!ex || ex.created_by !== user.uid) fail(404, "Custom exercise not found");
  const body = opts.body || {};
  if (!MUSCLES.some((g) => g.slug === body.muscle)) fail(422, "Unknown muscle group");
  await db.updateRow(ex, "exercises", {
    name: String(body.name || ex.name).trim(),
    muscle: body.muscle,
    secondary: body.secondary || "",
    equipment: body.equipment || "Bodyweight",
    difficulty: body.difficulty || "Beginner",
    ex_type: body.ex_type || "Compound",
    instructions: body.instructions || "",
  });
  return exerciseDict(ex);
});

route("DELETE", /^\/exercises\/(\d+)$/, async (_m, m) => {
  const user = currentUser();
  const ex = db.rowById("exercises", m[1]);
  if (!ex || ex.created_by !== user.uid) fail(404, "Custom exercise not found");
  if (ex.image) await db.removeMedia(`exercises/${ex.image}`).catch(() => {});
  await db.deleteRow("exercises", ex);
  return null;
});

route("POST", /^\/exercises\/(\d+)\/favorite$/, async (_m, m) => {
  const user = currentUser();
  const ex = db.rowById("exercises", m[1]);
  if (!ex || !exerciseVisible(ex, user)) fail(404, "Exercise not found");
  const existing = db
    .rows("exercise_favorites")
    .find((f) => f.user_id === user.uid && f.exercise_id === ex.uid);
  if (existing) {
    await db.deleteRow("exercise_favorites", existing);
    return { favorite: false };
  }
  await db.createRow("exercise_favorites", { user_id: user.uid, exercise_id: ex.uid });
  return { favorite: true };
});

route("POST", /^\/exercises\/(\d+)\/image$/, async (_m, m, opts) => {
  const user = currentUser();
  const ex = db.rowById("exercises", m[1]);
  if (!ex || ex.created_by !== user.uid) fail(404, "Custom exercise not found");
  const file = opts.formData ? opts.formData.get("file") : null;
  if (!file) fail(422, "Choose an image");
  const types = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp" };
  const ext = types[file.type];
  if (!ext) fail(422, "Use a PNG, JPEG or WebP image");
  if (file.size > 5 * 1024 * 1024) fail(413, "Image must be under 5 MB");
  const filename = `${ex.uid}${ext}`;
  await db.putMedia(`exercises/${filename}`, file);
  if (ex.image && ex.image !== filename) {
    await db.removeMedia(`exercises/${ex.image}`).catch(() => {});
  }
  await db.updateRow(ex, "exercises", { image: filename });
  return { image: `/media/exercises/${filename}` };
});

route("GET", /^\/exercises\/(\d+)\/history$/, async (_m, m) => {
  const user = currentUser();
  const ex = db.rowById("exercises", m[1]);
  if (!ex) fail(404, "Exercise not found");
  const sessions = db
    .rows("workout_sessions")
    .filter((s) => s.user_id === user.uid)
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return b.id - a.id;
    });
  const history = [];
  for (const session of sessions) {
    const sets = setsForSession(session.uid).filter((s) => s.exercise_id === ex.uid);
    if (!sets.length) continue;
    const ordered = sets.slice().sort((a, b) => (a.set_number || 0) - (b.set_number || 0) || a.id - b.id);
    history.push({
      session_id: session.id,
      name: session.name,
      date: session.date,
      sets: ordered.map(setDict),
      volume: round1(
        ordered.filter((s) => s.completed).reduce((sum, s) => sum + (s.weight || 0) * (s.reps || 0), 0)
      ),
      best_1rm: Math.max(0, ...ordered.map((s) => estimate1rm(s.weight, s.reps))),
    });
    if (history.length >= 30) break;
  }
  return { pr: exercisePr(user.uid, ex.uid), history };
});

/* ----- nutrition ----- */

route("GET", /^\/nutrition\/targets$/, async () => {
  const user = currentUser();
  return calcTargets(user, currentWeightKg(user.uid));
});

route("GET", /^\/meals$/, async () => {
  const user = currentUser();
  return userMeals(user.uid).map((m) => ({ id: m.id, name: m.name }));
});

route("POST", /^\/meals$/, async (_m, _p, opts) => {
  const user = currentUser();
  const name = String((opts.body || {}).name || "").trim();
  if (!name) fail(422, "Enter a meal name");
  const meals = userMeals(user.uid);
  if (meals.some((m) => m.name === name)) fail(409, "A meal with that name already exists");
  const meal = await db.createRow("meal_categories", {
    user_id: user.uid,
    name,
    position: meals.length,
  });
  return { id: meal.id, name: meal.name };
});

route("PUT", /^\/meals\/(\d+)$/, async (_m, m, opts) => {
  const user = currentUser();
  const meal = db.rowById("meal_categories", m[1]);
  if (!meal || meal.user_id !== user.uid) fail(404, "Meal not found");
  const name = String((opts.body || {}).name || "").trim();
  if (!name) fail(422, "Enter a meal name");
  await db.updateRow(meal, "meal_categories", { name });
  return { id: meal.id, name: meal.name };
});

route("DELETE", /^\/meals\/(\d+)$/, async (_m, m) => {
  const user = currentUser();
  const meal = db.rowById("meal_categories", m[1]);
  if (!meal || meal.user_id !== user.uid) fail(404, "Meal not found");
  if (userMeals(user.uid).length <= 1) fail(409, "Keep at least one meal category");
  await db.deleteRow("meal_categories", meal);
  return null;
});

route("GET", /^\/foods$/, async (_m, _p, opts) => {
  const query = opts.query;
  const q = (query.get("q") || "").trim().toLowerCase();
  const limit = Math.min(500, Math.max(1, Number(query.get("limit") || 30)));
  let foods = db.rows("foods");
  if (q) foods = foods.filter((f) => String(f.name || "").toLowerCase().includes(q));
  foods.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return foods.slice(0, limit).map(foodDict);
});

route("POST", /^\/foods$/, async (_m, _p, opts) => {
  const owner = requireOwner(currentUser());
  const body = opts.body || {};
  if (!String(body.name || "").trim()) fail(422, "Enter a food name");
  if (!(Number(body.calories) >= 0)) fail(422, "Enter calories");
  if (!(Number(body.serving_grams) > 0)) fail(422, "Serving weight must be more than zero");
  const food = await db.createRow("foods", {
    name: String(body.name).trim(),
    category: body.category || "Other",
    calories: Number(body.calories),
    protein: Number(body.protein) || 0,
    carbs: Number(body.carbs) || 0,
    fat: Number(body.fat) || 0,
    serving_label: body.serving_label || "100 g",
    serving_grams: Number(body.serving_grams),
    is_liquid: Boolean(body.is_liquid),
    measure: body.measure === "piece" ? "piece" : "weight",
    created_by: owner.uid,
    created_at: nowText(),
  });
  return foodDict(food);
});

route("PUT", /^\/foods\/(\d+)$/, async (_m, m, opts) => {
  requireOwner(currentUser());
  const food = db.rowById("foods", m[1]);
  if (!food) fail(404, "Food not found");
  const body = opts.body || {};
  await db.updateRow(food, "foods", {
    name: String(body.name || food.name).trim(),
    category: body.category || "Other",
    calories: Number(body.calories),
    protein: Number(body.protein) || 0,
    carbs: Number(body.carbs) || 0,
    fat: Number(body.fat) || 0,
    serving_label: body.serving_label || "100 g",
    serving_grams: Number(body.serving_grams) || 100,
    is_liquid: Boolean(body.is_liquid),
    measure: body.measure === "piece" ? "piece" : "weight",
  });
  return foodDict(food);
});

route("DELETE", /^\/foods\/(\d+)$/, async (_m, m) => {
  requireOwner(currentUser());
  const food = db.rowById("foods", m[1]);
  if (!food) fail(404, "Food not found");
  await db.deleteRow("foods", food);
  return null;
});

route("GET", /^\/nutrition\/day$/, async (_m, _p, opts) => {
  const user = currentUser();
  const day = opts.query.get("day") || todayISO();
  const meals = userMeals(user.uid);
  const entries = db
    .rows("food_entries")
    .filter((e) => e.user_id === user.uid && e.date === day)
    .sort((a, b) => a.id - b.id);
  const totals = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  const byMeal = new Map(meals.map((m) => [m.uid, []]));
  for (const entry of entries) {
    byMeal.get(entry.meal_id)?.push(entryDict(entry));
    totals.calories += entry.calories;
    totals.protein += entry.protein;
    totals.carbs += entry.carbs;
    totals.fat += entry.fat;
  }
  const goal = calcTargets(user, currentWeightKg(user.uid)).effective;
  return {
    date: day,
    targets: goal,
    totals: {
      calories: round1(totals.calories),
      protein: round1(totals.protein),
      carbs: round1(totals.carbs),
      fat: round1(totals.fat),
    },
    remaining: {
      calories: round1(goal.calories - totals.calories),
      protein: round1(goal.protein - totals.protein),
      carbs: round1(goal.carbs - totals.carbs),
      fat: round1(goal.fat - totals.fat),
    },
    meals: meals.map((meal) => {
      const list = byMeal.get(meal.uid) || [];
      return {
        id: meal.id,
        name: meal.name,
        entries: list,
        totals: {
          calories: round1(list.reduce((sum, e) => sum + e.calories, 0)),
          protein: round1(list.reduce((sum, e) => sum + e.protein, 0)),
          carbs: round1(list.reduce((sum, e) => sum + e.carbs, 0)),
          fat: round1(list.reduce((sum, e) => sum + e.fat, 0)),
        },
      };
    }),
  };
});

route("GET", /^\/nutrition\/range$/, async (_m, _p, opts) => {
  const user = currentUser();
  const start = opts.query.get("start");
  const end = opts.query.get("end");
  if (!start || !end) fail(422, "Start and end dates are required");
  if (end < start) fail(422, "End date must be after start date");
  const byDate = new Map();
  for (const entry of db.rows("food_entries")) {
    if (entry.user_id !== user.uid || entry.date < start || entry.date > end) continue;
    if (!byDate.has(entry.date)) {
      byDate.set(entry.date, { date: entry.date, calories: 0, protein: 0, carbs: 0, fat: 0 });
    }
    const row = byDate.get(entry.date);
    row.calories += entry.calories;
    row.protein += entry.protein;
    row.carbs += entry.carbs;
    row.fat += entry.fat;
  }
  const series = Array.from(byDate.values())
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map((r) => ({
      date: r.date,
      calories: round1(r.calories),
      protein: round1(r.protein),
      carbs: round1(r.carbs),
      fat: round1(r.fat),
    }));
  return { start, end, series };
});

route("POST", /^\/nutrition\/entries$/, async (_m, _p, opts) => {
  const user = currentUser();
  const body = opts.body || {};
  const food = db.rowById("foods", body.food_id);
  if (!food) fail(404, "Food not found");
  const meal = db.rowById("meal_categories", body.meal_id);
  if (!meal || meal.user_id !== user.uid) fail(404, "Meal not found");
  const quantity = Number(body.quantity);
  if (!(quantity > 0)) fail(422, "Quantity must be more than zero");
  const macros = computeEntry(food, quantity, body.unit || "g");
  const entry = await db.createRow("food_entries", {
    user_id: user.uid,
    meal_id: meal.uid,
    food_id: food.uid,
    name: food.name,
    date: body.date || todayISO(),
    quantity,
    unit: body.unit || "g",
    ...macros,
    version: 1,
    created_at: nowText(),
  });
  return entryDict(entry);
});

route("PATCH", /^\/nutrition\/entries\/(\d+)$/, async (_m, m, opts) => {
  const user = currentUser();
  const entry = db.rowById("food_entries", m[1]);
  if (!entry || entry.user_id !== user.uid) fail(404, "Entry not found");
  checkVersion(opts.ifVersion, entry.version, "food diary entry");
  const body = opts.body || {};
  if ("meal_id" in body) {
    const meal = db.rowById("meal_categories", body.meal_id);
    if (!meal || meal.user_id !== user.uid) fail(404, "Meal not found");
  }
  const quantity = "quantity" in body ? Number(body.quantity) : entry.quantity;
  const unit = "unit" in body ? body.unit : entry.unit;
  const changes = {
    quantity,
    unit,
    version: (entry.version || 1) + 1,
  };
  const food = entry.food_id ? db.rowByUid("foods", entry.food_id) : null;
  if (food) Object.assign(changes, computeEntry(food, quantity, unit));
  if ("meal_id" in body) {
    const meal = db.rowById("meal_categories", body.meal_id);
    changes.meal_id = meal.uid;
  }
  if ("date" in body) changes.date = body.date;
  await db.updateRow(entry, "food_entries", changes);
  return entryDict(entry);
});

route("DELETE", /^\/nutrition\/entries\/(\d+)$/, async (_m, m, opts) => {
  const user = currentUser();
  const entry = db.rowById("food_entries", m[1]);
  if (!entry || entry.user_id !== user.uid) fail(404, "Entry not found");
  checkVersion(opts.ifVersion, entry.version, "food diary entry");
  await db.deleteRow("food_entries", entry);
  return null;
});

route("GET", /^\/nutrition\/week$/, async () => {
  const user = currentUser();
  const today = todayISO();
  const start = addDays(today, -6);
  const goal = calcTargets(user, currentWeightKg(user.uid)).effective;
  const byDate = {};
  for (const entry of db.rows("food_entries")) {
    if (entry.user_id !== user.uid || entry.date < start || entry.date > today) continue;
    if (!byDate[entry.date]) byDate[entry.date] = { calories: 0, protein: 0 };
    byDate[entry.date].calories += entry.calories;
    byDate[entry.date].protein += entry.protein;
  }
  const days = [];
  for (let i = 0; i < 7; i += 1) {
    const iso = addDays(start, i);
    const info = byDate[iso] || { calories: 0, protein: 0 };
    days.push({
      date: iso,
      calories: round0(info.calories),
      protein: round0(info.protein),
      target: goal.calories,
    });
  }
  const avg = round0(days.reduce((sum, d) => sum + d.calories, 0) / 7);
  return { days, average_calories: avg, target: goal.calories };
});

/* ----- workouts ----- */

route("GET", /^\/routines$/, async () => {
  const user = currentUser();
  return db
    .rows("routines")
    .filter((r) => r.user_id === user.uid)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(routineDict);
});

async function saveRoutineExercises(routineUid, exercises) {
  for (let position = 0; position < exercises.length; position += 1) {
    const item = exercises[position];
    const ex = db.rowById("exercises", item.exercise_id);
    if (!ex) fail(422, "Unknown exercise");
    await db.createRow("routine_exercises", {
      routine_id: routineUid,
      exercise_id: ex.uid,
      position,
      target_sets: item.target_sets ?? 3,
      target_reps: item.target_reps ?? 10,
      rest_seconds: item.rest_seconds ?? 90,
    });
  }
}

route("POST", /^\/routines$/, async (_m, _p, opts) => {
  const user = currentUser();
  const body = opts.body || {};
  const name = String(body.name || "").trim();
  if (!name) fail(422, "Give the routine a name");
  for (const item of body.exercises || []) {
    if (!db.rowById("exercises", item.exercise_id)) fail(422, "Unknown exercise");
  }
  const routine = await db.createRow("routines", {
    user_id: user.uid,
    name,
    description: body.description || "",
    created_at: nowText(),
  });
  await saveRoutineExercises(routine.uid, body.exercises || []);
  return routineDict(routine);
});

route("PUT", /^\/routines\/(\d+)$/, async (_m, m, opts) => {
  const user = currentUser();
  const routine = ownedRoutine(user, m[1]);
  const body = opts.body || {};
  const name = String(body.name || "").trim();
  if (!name) fail(422, "Give the routine a name");
  for (const item of body.exercises || []) {
    if (!db.rowById("exercises", item.exercise_id)) fail(422, "Unknown exercise");
  }
  await db.updateRow(routine, "routines", { name, description: body.description || "" });
  for (const old of db.rows("routine_exercises").filter((r) => r.routine_id === routine.uid)) {
    await db.deleteRow("routine_exercises", old);
  }
  await saveRoutineExercises(routine.uid, body.exercises || []);
  return routineDict(routine);
});

route("DELETE", /^\/routines\/(\d+)$/, async (_m, m) => {
  const user = currentUser();
  const routine = ownedRoutine(user, m[1]);
  await db.deleteRow("routines", routine);
  return null;
});

route("GET", /^\/sessions$/, async (_m, _p, opts) => {
  const user = currentUser();
  const limit = Math.min(100, Math.max(1, Number(opts.query.get("limit") || 20)));
  const sessions = db
    .rows("workout_sessions")
    .filter((s) => s.user_id === user.uid)
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return b.id - a.id;
    })
    .slice(0, limit);
  return sessions.map((s) => {
    const sets = setsForSession(s.uid);
    return {
      id: s.id,
      name: s.name,
      date: s.date,
      finished: s.finished_at !== null && s.finished_at !== undefined,
      volume: round1(
        sets.filter((x) => x.completed).reduce((sum, x) => sum + (x.weight || 0) * (x.reps || 0), 0)
      ),
      sets: sets.filter((x) => x.completed).length,
      exercise_count: new Set(sets.map((x) => x.exercise_id)).size,
    };
  });
});

route("GET", /^\/sessions\/active$/, async () => {
  const user = currentUser();
  const session = db
    .rows("workout_sessions")
    .filter((s) => s.user_id === user.uid && (s.finished_at === null || s.finished_at === undefined))
    .sort((a, b) => b.id - a.id)[0];
  return session ? sessionPayload(session, user.uid) : false;
});

route("POST", /^\/sessions$/, async (_m, _p, opts) => {
  const user = currentUser();
  const body = opts.body || {};
  const existing = db
    .rows("workout_sessions")
    .find((s) => s.user_id === user.uid && (s.finished_at === null || s.finished_at === undefined));
  if (existing) {
    fail(409, "You already have an active workout. Finish or discard it first.");
  }
  let routine = null;
  if (body.routine_id !== null && body.routine_id !== undefined) {
    routine = ownedRoutine(user, body.routine_id);
  }
  const name = String(body.name || (routine ? routine.name : "Workout") || "Workout").trim();
  const session = await db.createRow("workout_sessions", {
    user_id: user.uid,
    routine_id: routine ? routine.uid : null,
    name,
    date: body.date || todayISO(),
    started_at: nowText(),
    finished_at: null,
    note: "",
  });
  return sessionPayload(session, user.uid);
});

route("GET", /^\/sessions\/(\d+)$/, async (_m, m) => {
  const user = currentUser();
  return sessionPayload(ownedSession(user, m[1]), user.uid);
});

route("PATCH", /^\/sessions\/(\d+)$/, async (_m, m, opts) => {
  const user = currentUser();
  const session = ownedSession(user, m[1]);
  const body = opts.body || {};
  const changes = {};
  if ("name" in body && body.name) changes.name = String(body.name).trim();
  if ("note" in body && body.note !== null && body.note !== undefined) changes.note = body.note;
  if (body.finished === true && !session.finished_at) changes.finished_at = nowText();
  if (body.finished === false) changes.finished_at = null;
  if (Object.keys(changes).length) await db.updateRow(session, "workout_sessions", changes);
  return sessionPayload(session, user.uid);
});

route("DELETE", /^\/sessions\/(\d+)$/, async (_m, m) => {
  const user = currentUser();
  const session = ownedSession(user, m[1]);
  await db.deleteRow("workout_sessions", session);
  return null;
});

route("POST", /^\/sessions\/(\d+)\/sets$/, async (_m, m, opts) => {
  const user = currentUser();
  const session = ownedSession(user, m[1]);
  if (session.finished_at) fail(409, "This workout is already finished");
  const body = opts.body || {};
  const ex = db.rowById("exercises", body.exercise_id);
  if (!ex) fail(422, "Unknown exercise");
  const existing = db
    .rows("workout_sets")
    .filter((s) => s.session_id === session.uid && s.exercise_id === ex.uid);
  const setNumber = body.set_number || existing.length + 1;
  const row = await db.createRow("workout_sets", {
    session_id: session.uid,
    exercise_id: ex.uid,
    set_number: setNumber,
    weight: Number(body.weight) || 0,
    reps: Number(body.reps) || 0,
    completed: body.completed === undefined ? true : Boolean(body.completed),
    created_at: nowText(),
  });
  return setDict(row);
});

route("PATCH", /^\/sets\/(\d+)$/, async (_m, m, opts) => {
  const user = currentUser();
  const row = db.rowById("workout_sets", m[1]);
  if (!row) fail(404, "Set not found");
  const session = ownedSession(user, db.idForUid("workout_sessions", row.session_id));
  if (session.finished_at) fail(409, "This workout is already finished");
  const body = opts.body || {};
  const changes = {};
  for (const key of ["weight", "reps", "completed", "set_number"]) {
    if (key in body && body[key] !== null && body[key] !== undefined) changes[key] = body[key];
  }
  if (Object.keys(changes).length) await db.updateRow(row, "workout_sets", changes);
  return setDict(row);
});

route("DELETE", /^\/sets\/(\d+)$/, async (_m, m) => {
  const user = currentUser();
  const row = db.rowById("workout_sets", m[1]);
  if (!row) fail(404, "Set not found");
  const session = ownedSession(user, db.idForUid("workout_sessions", row.session_id));
  if (session.finished_at) fail(409, "This workout is already finished");
  await db.deleteRow("workout_sets", row);
  return null;
});

/* ----- stats ----- */

route("GET", /^\/stats$/, async (_m, _p, opts) => {
  const user = currentUser();
  const start = opts.query.get("start");
  const end = opts.query.get("end");
  if (!start || !end) fail(422, "Start and end dates are required");
  if (end < start) fail(422, "End date must be after start date");

  const weights = userWeights(user.uid)
    .filter((w) => w.date <= end)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const inRange = weights.filter((w) => w.date >= start);
  const first = inRange.length ? inRange[0].weight_kg : weights.length ? weights[weights.length - 1].weight_kg : null;
  const current = inRange.length ? inRange[inRange.length - 1].weight_kg : weights.length ? weights[weights.length - 1].weight_kg : null;

  const userSessions = db.rows("workout_sessions").filter((s) => s.user_id === user.uid);
  const sessionsFinished = userSessions
    .filter((s) => s.date >= start && s.date <= end && s.finished_at)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  const sessionVolumeAll = (session) =>
    setsForSession(session.uid)
      .filter((x) => x.completed)
      .reduce((sum, x) => sum + (x.weight || 0) * (x.reps || 0), 0);

  let totalVolume = 0;
  const perDay = {};
  for (const session of sessionsFinished) {
    const volume = sessionVolumeAll(session);
    totalVolume += volume;
    perDay[session.date] = round1((perDay[session.date] || 0) + volume);
  }
  totalVolume = round1(totalVolume);

  const setRows = [];
  const sessionByUid = new Map(userSessions.map((s) => [s.uid, s]));
  for (const set of db.rows("workout_sets")) {
    if (!set.completed) continue;
    const session = sessionByUid.get(set.session_id);
    if (!session || session.date < start || session.date > end) continue;
    const ex = db.rowByUid("exercises", set.exercise_id);
    if (!ex) continue;
    setRows.push({ reps: set.reps, muscle: ex.muscle, name: ex.name, id: ex.id });
  }
  const totalSets = setRows.length;
  const totalReps = setRows.reduce((sum, r) => sum + (r.reps || 0), 0);
  const muscles = {};
  for (const r of setRows) muscles[r.muscle] = (muscles[r.muscle] || 0) + 1;

  const nutritionMap = new Map();
  for (const entry of db.rows("food_entries")) {
    if (entry.user_id !== user.uid || entry.date < start || entry.date > end) continue;
    if (!nutritionMap.has(entry.date)) {
      nutritionMap.set(entry.date, { date: entry.date, calories: 0, protein: 0, carbs: 0, fat: 0 });
    }
    const n = nutritionMap.get(entry.date);
    n.calories += entry.calories;
    n.protein += entry.protein;
    n.carbs += entry.carbs;
    n.fat += entry.fat;
  }
  const nutritionSeries = Array.from(nutritionMap.values())
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .map((n) => ({
      date: n.date,
      calories: round0(n.calories),
      protein: round0(n.protein),
      carbs: round0(n.carbs),
      fat: round0(n.fat),
    }));
  const daysLogged = nutritionSeries.length;
  const periodDays = Math.max(1, Math.round((parseDate(end) - parseDate(start)) / 86400000) + 1);

  const prMap = new Map();
  for (const set of db.rows("workout_sets")) {
    if (!set.completed) continue;
    const session = sessionByUid.get(set.session_id);
    if (!session) continue;
    const ex = db.rowByUid("exercises", set.exercise_id);
    if (!ex) continue;
    const list = prMap.get(ex.uid) || [];
    list.push({ weight: set.weight, reps: set.reps, date: session.date });
    prMap.set(ex.uid, list);
  }
  const prRows = [];
  for (const [exUid, list] of prMap) {
    const ex = db.rowByUid("exercises", exUid);
    const maxWeight = Math.max(...list.map((x) => x.weight));
    let best = list[0];
    for (const item of list) {
      if (estimate1rm(item.weight, item.reps) > estimate1rm(best.weight, best.reps)) best = item;
    }
    prRows.push({
      exercise_id: ex.id,
      exercise: ex.name,
      max_weight: maxWeight,
      est_1rm: estimate1rm(best.weight, best.reps),
      reps: best.reps,
      date: best.date,
    });
  }
  prRows.sort((a, b) => (b.est_1rm || 0) - (a.est_1rm || 0));

  const durationMin = (session) => {
    if (!session.finished_at) return 0;
    const a = parseTime(session.started_at);
    const b = parseTime(session.finished_at);
    if (!a || !b) return 0;
    return Math.max(0, (b - a) / 60000);
  };
  const avgDuration = sessionsFinished.length
    ? round1(sessionsFinished.reduce((sum, s) => sum + durationMin(s), 0) / sessionsFinished.length)
    : 0;

  return {
    range: { start, end, days: periodDays },
    weight: {
      series: inRange.map((w) => ({ date: w.date, weight: w.weight_kg })),
      start: first,
      current,
      change: first && current ? round1(current - first) : 0,
    },
    workouts: {
      count: sessionsFinished.length,
      volume: totalVolume,
      sets: totalSets,
      reps: totalReps,
      avg_duration: avgDuration,
      per_day: Object.keys(perDay)
        .sort()
        .map((date) => ({ date, volume: perDay[date] })),
      muscles: Object.keys(muscles)
        .map((muscle) => ({ muscle, sets: muscles[muscle] }))
        .sort((a, b) => b.sets - a.sets),
      per_week: round1(sessionsFinished.length / (periodDays / 7)),
    },
    nutrition: {
      days_logged: daysLogged,
      avg_calories: daysLogged
        ? round0(nutritionSeries.reduce((sum, n) => sum + n.calories, 0) / daysLogged)
        : 0,
      avg_protein: daysLogged
        ? round0(nutritionSeries.reduce((sum, n) => sum + n.protein, 0) / daysLogged)
        : 0,
      avg_carbs: daysLogged
        ? round0(nutritionSeries.reduce((sum, n) => sum + n.carbs, 0) / daysLogged)
        : 0,
      avg_fat: daysLogged
        ? round0(nutritionSeries.reduce((sum, n) => sum + n.fat, 0) / daysLogged)
        : 0,
      series: nutritionSeries,
      consistency: round0((daysLogged / periodDays) * 100),
    },
    prs: prRows.slice(0, 10),
  };
});

route("GET", /^\/calendar$/, async (_m, _p, opts) => {
  const user = currentUser();
  const month = opts.query.get("month") || "";
  if (!/^\d{4}-\d{2}$/.test(month)) fail(422, "Invalid month");
  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(5, 7));
  const first = `${month}-01`;
  const lastDay = new Date(year, mon, 0).getDate();
  const last = `${month}-${pad(lastDay)}`;
  const days = {};

  const sessions = db
    .rows("workout_sessions")
    .filter((s) => s.user_id === user.uid && s.date >= first && s.date <= last)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  for (const s of sessions) {
    if (!days[s.date]) days[s.date] = { workouts: [], calories: 0, weight: null };
    days[s.date].workouts.push({ id: s.id, name: s.name });
  }
  for (const entry of db.rows("food_entries")) {
    if (entry.user_id !== user.uid || entry.date < first || entry.date > last) continue;
    if (!days[entry.date]) days[entry.date] = { workouts: [], calories: 0, weight: null };
    if (!days[entry.date]._cal) days[entry.date]._cal = 0;
    days[entry.date]._cal += entry.calories;
  }
  for (const w of db.rows("weight_entries")) {
    if (w.user_id !== user.uid || w.date < first || w.date > last) continue;
    if (!days[w.date]) days[w.date] = { workouts: [], calories: 0, weight: null };
    days[w.date].weight = w.weight_kg;
  }
  const firstWeekday = (new Date(year, mon - 1, 1).getDay() + 6) % 7;
  return {
    month,
    first_weekday: firstWeekday,
    days: Object.keys(days)
      .sort()
      .map((date) => {
        const d = days[date];
        const item = { date, workouts: d.workouts, calories: round0(d._cal || 0), weight: d.weight };
        return item;
      }),
  };
});

route("GET", /^\/dashboard$/, async () => {
  const user = currentUser();
  const today = todayISO();
  const weight = currentWeightKg(user.uid);
  const target = calcTargets(user, weight);

  const todayEntries = db
    .rows("food_entries")
    .filter((e) => e.user_id === user.uid && e.date === today);
  const totals = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  for (const e of todayEntries) {
    totals.calories += e.calories;
    totals.protein += e.protein;
    totals.carbs += e.carbs;
    totals.fat += e.fat;
  }

  const weekStart = addDays(today, -6);
  const weekMap = {};
  for (const e of db.rows("food_entries")) {
    if (e.user_id !== user.uid || e.date < weekStart || e.date > today) continue;
    weekMap[e.date] = (weekMap[e.date] || 0) + e.calories;
  }
  const week = [];
  for (let i = 0; i < 7; i += 1) {
    const date = addDays(weekStart, i);
    week.push({ date, calories: round0(weekMap[date] || 0) });
  }

  const active = db
    .rows("workout_sessions")
    .filter((s) => s.user_id === user.uid && (s.finished_at === null || s.finished_at === undefined))
    .sort((a, b) => b.id - a.id)[0];

  const recent = db
    .rows("workout_sessions")
    .filter((s) => s.user_id === user.uid && s.finished_at)
    .sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return b.id - a.id;
    })
    .slice(0, 4)
    .map((s) => {
      const sets = setsForSession(s.uid);
      const volume = sets.reduce((sum, x) => sum + (x.weight || 0) * (x.reps || 0), 0);
      return { id: s.id, name: s.name, date: s.date, volume: round1(volume) };
    });

  const seriesStart = addDays(today, -30);
  const weightSeries = db
    .rows("weight_entries")
    .filter((w) => w.user_id === user.uid && w.date >= seriesStart)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  return {
    date: today,
    targets: target.effective,
    totals: {
      calories: round0(totals.calories),
      protein: round0(totals.protein),
      carbs: round0(totals.carbs),
      fat: round0(totals.fat),
    },
    week,
    weight: {
      current: weight,
      change_30d:
        weightSeries.length > 1
          ? round1(
              weightSeries[weightSeries.length - 1].weight_kg - weightSeries[0].weight_kg
            )
          : 0,
      series: weightSeries.map((w) => ({ date: w.date, weight: w.weight_kg })),
    },
    active_session: active
      ? { id: active.id, name: active.name, date: active.date }
      : null,
    recent,
  };
});

/* ---------- entry point ---------- */

export async function request(method, path, opts = {}) {
  await db.ready();
  const [cleanPath, queryText] = String(path).split("?");
  const query = new URLSearchParams(queryText || "");
  const upper = String(method || "GET").toUpperCase();
  for (const entry of routes) {
    if (entry.method !== upper) continue;
    const match = entry.pattern.exec(cleanPath);
    if (!match) continue;
    const result = await entry.handler(cleanPath, match, { ...opts, query });
    if (upper !== "GET" && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("fitter:local-write"));
    }
    return result;
  }
  fail(404, `Local endpoint not found: ${upper} ${cleanPath}`);
}

export async function init() {
  await db.ready();
}

export { verifyPassword, hashPassword };
