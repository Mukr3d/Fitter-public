/* Offline support: a read cache and a write queue in IndexedDB.
 *
 * Reads: every successful GET is stored, so screens that have been opened once
 * keep working without a connection.
 *
 * Writes: a mutation that fails because the network is gone is stored in the
 * queue instead of being lost, then replayed in order when the connection is
 * back. Each queued op gets its own op id, which the server records: a replay
 * after a lost response returns the original result instead of logging the same
 * meal or set twice. Edits and deletes of existing records also remember the
 * version they were built on; if the record changed on another device since,
 * the server answers 409 and the op is parked as a conflict for the user to
 * resolve, rather than silently overwriting the other change.
 */

import * as config from "./config.js";

const DB_NAME = "fitter-offline";
const DB_VERSION = 1;
const CACHE_LIMIT = 250;
const PRUNE_EVERY = 40;

let dbPromise = null;
let dbUnavailable = false;
let scope = "anon";
let putsSincePrune = 0;

/* ---------- database plumbing ---------- */

function openDb() {
  if (dbUnavailable) return Promise.reject(new Error("IndexedDB unavailable"));
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("cache")) {
          db.createObjectStore("cache", { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains("queue")) {
          const queue = db.createObjectStore("queue", { keyPath: "id" });
          queue.createIndex("user", "user", { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("IndexedDB failed to open"));
    }).catch((err) => {
      dbUnavailable = true;
      throw err;
    });
  }
  return dbPromise;
}

function run(name, mode, fn) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(name, mode);
        let request;
        try {
          request = fn(tx.objectStore(name));
        } catch (err) {
          reject(err);
          return;
        }
        tx.oncomplete = () => resolve(request ? request.result : undefined);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error("IndexedDB aborted"));
      })
  );
}

const cacheKey = (path) => `${scope}:${path}`;
const newId = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `op-${Date.now()}-${Math.random().toString(16).slice(2)}`;

export function setScope(user) {
  scope = user && user.id != null ? `u${user.id}` : "anon";
}

/* ---------- local workout draft ----------
 * Starting a workout while offline cannot know the server's session id, so the
 * workout is kept here under a placeholder id ("local-…"). Sets and notes queue
 * against that placeholder; as soon as the queued POST /sessions lands, its real
 * id is written into the paths still waiting behind it (adoptLocalSession).
 */

const LOCAL_PREFIX = "local-";
const draftKey = () => `${scope}:local-session`;

export const isLocalId = (id) => typeof id === "string" && id.startsWith(LOCAL_PREFIX);

export const newLocalId = () => `${LOCAL_PREFIX}${newId()}`;

export async function draftGet() {
  if (config.isApp()) return null; // the app keeps workouts in its own local database
  try {
    const row = await run("cache", "readonly", (store) => store.get(draftKey()));
    return row ? row.data : null;
  } catch {
    return null;
  }
}

export async function draftPut(session) {
  if (config.isApp()) return session;
  try {
    await run("cache", "readwrite", (store) =>
      store.put({ key: draftKey(), scope, draft: true, data: session, savedAt: Date.now() })
    );
  } catch {
    /* the draft is best effort, like the read cache */
  }
  return session;
}

export async function draftClear() {
  if (config.isApp()) return;
  try {
    await run("cache", "readwrite", (store) => store.delete(draftKey()));
  } catch {
    /* ignore */
  }
}

/* ---------- read cache ---------- */

export async function cacheGet(path) {
  try {
    const row = await run("cache", "readonly", (store) => store.get(cacheKey(path)));
    return row ? { data: row.data, savedAt: row.savedAt || 0 } : null;
  } catch {
    return null;
  }
}

export async function cachePut(path, data) {
  try {
    await run("cache", "readwrite", (store) =>
      store.put({ key: cacheKey(path), scope, path, data, savedAt: Date.now() })
    );
    if ((putsSincePrune += 1) >= PRUNE_EVERY) {
      putsSincePrune = 0;
      pruneCache();
    }
  } catch {
    /* the cache is best effort: never break a request because of it */
  }
}

async function pruneCache() {
  try {
    const rows = await run("cache", "readonly", (store) => store.getAll());
    // The unsynced workout draft lives in this store too and must never be evicted.
    const cached = Array.isArray(rows) ? rows.filter((row) => !row.draft) : [];
    if (cached.length <= CACHE_LIMIT) return;
    const stale = cached
      .sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0))
      .slice(0, cached.length - CACHE_LIMIT);
    await run("cache", "readwrite", (store) => {
      for (const row of stale) store.delete(row.key);
      return null;
    });
  } catch {
    /* ignore */
  }
}

export async function clearCache() {
  try {
    const rows = await run("cache", "readonly", (store) => store.getAll());
    const mine = (rows || []).filter((row) => row.scope === scope);
    if (!mine.length) return;
    await run("cache", "readwrite", (store) => {
      for (const row of mine) store.delete(row.key);
      return null;
    });
  } catch {
    /* ignore */
  }
}

/* ---------- write queue ---------- */

function describe({ method, path }) {
  const clean = path.split("?")[0];
  const rules = [
    [/^\/nutrition\/entries$/, "Log a food"],
    [/^\/nutrition\/entries\/\d+$/, method === "DELETE" ? "Delete a food entry" : "Edit a food entry"],
    [/^\/meals$/, "Add a meal category"],
    [/^\/meals\/\d+$/, "Change a meal category"],
    [/^\/weights$/, "Log a weigh-in"],
    [/^\/weights\/\d+$/, "Delete a weigh-in"],
    [/^\/sessions\/[^/]+\/sets$/, "Log a workout set"],
    [/^\/sessions\/[^/]+$/, method === "DELETE" ? "Delete a workout" : "Update a workout"],
    [/^\/sessions$/, "Start a workout"],
    [/^\/routines$/, "Create a routine"],
    [/^\/routines\/\d+$/, "Change a routine"],
    [/^\/sets\/\d+$/, "Delete a set"],
    [/^\/exercises\/\d+\/favorite$/, "Toggle a favourite"],
    [/^\/exercises$/, "Add an exercise"],
    [/^\/exercises\/\d+$/, "Change an exercise"],
    [/^\/foods$/, "Add a food"],
    [/^\/foods\/\d+$/, "Change a food"],
    [/^\/profile$/, "Edit the profile"],
  ];
  for (const [pattern, label] of rules) if (pattern.test(clean)) return label;
  return `${method} ${clean}`;
}

export async function enqueue({ method, path, body, ifVersion, summary }) {
  const op = {
    id: newId(),
    user: scope,
    method,
    path,
    body: body === undefined ? null : body,
    ifVersion: ifVersion === undefined ? null : ifVersion,
    summary: summary || describe({ method, path }),
    state: "pending",
    error: null,
    attempts: 0,
    createdAt: Date.now(),
  };
  try {
    await run("queue", "readwrite", (store) => store.add(op));
  } catch {
    return null;
  }
  broadcast();
  return op;
}

export async function listQueue() {
  try {
    const rows = await run("queue", "readonly", (store) => store.getAll());
    return (rows || []).filter((op) => op.user === scope).sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    return [];
  }
}

export async function counts() {
  const ops = await listQueue();
  return {
    total: ops.length,
    pending: ops.filter((op) => op.state === "pending").length,
    conflicts: ops.filter((op) => op.state === "conflict").length,
    failed: ops.filter((op) => op.state === "failed").length,
  };
}

async function saveOp(op) {
  try {
    await run("queue", "readwrite", (store) => store.put(op));
  } catch {
    /* ignore */
  }
  broadcast();
}

export async function discard(id) {
  try {
    await run("queue", "readwrite", (store) => store.delete(id));
  } catch {
    /* ignore */
  }
  broadcast();
}

/* Discard a workout that never reached the server: its queued writes would
 * target a session id the server has never seen, so drop them instead. */
export async function dropLocalSession(localId) {
  const pending = (await listQueue()).filter((op) => op.state === "pending");
  for (const op of pending) {
    // Only one workout can be active, so the pending create belongs to this draft.
    const isThisCreate = op.method === "POST" && op.path.split("?")[0] === "/sessions";
    if (isThisCreate || op.path.includes(`/sessions/${localId}`)) await discard(op.id);
  }
  await draftClear();
}

/** Keep the local version of a conflicted change: resend it ignoring versions. */
export async function keepMine(id) {
  const ops = await listQueue();
  const op = ops.find((entry) => entry.id === id);
  if (!op) return;
  await saveOp({ ...op, state: "pending", ifVersion: null, error: null });
  return syncNow();
}

function broadcast() {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  counts().then((summary) => {
    window.dispatchEvent(new CustomEvent("fitter:queue-changed", { detail: summary }));
  });
}

/* ---------- replay ---------- */

let running = null;

export function syncNow() {
  if (!running) {
    running = replayAll().finally(() => {
      running = null;
    });
  }
  return running;
}

/* The queued workout reached the server: replace the placeholder id in every
 * queued path that still uses it, then retire the local draft. */
async function adoptLocalSession(realId) {
  for (const op of await listQueue()) {
    if (op.state !== "pending" || !op.path.includes("/sessions/local-")) continue;
    const path = op.path.replace(/\/sessions\/local-[^/?]+/g, `/sessions/${realId}`);
    await saveOp({ ...op, path });
  }
  const draft = await draftGet();
  if (draft && isLocalId(draft.id)) await draftClear();
}

async function replayAll() {
  const summary = { applied: 0, conflicts: 0, failed: 0, stopped: false };
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { ...summary, offline: true };
  }

  // Each op is re-read by id before it is sent: adopting a real session id
  // rewrites the paths of the ops still waiting behind it.
  const ids = (await listQueue()).filter((op) => op.state === "pending").map((op) => op.id);
  for (const id of ids) {
    const op = (await listQueue()).find((entry) => entry.id === id);
    if (!op || op.state !== "pending") continue;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      summary.stopped = true;
      break;
    }

    const headers = { "X-Client-Op-Id": op.id };
    if (op.body !== null && op.body !== undefined) headers["Content-Type"] = "application/json";
    if (op.ifVersion !== null && op.ifVersion !== undefined) {
      headers["X-Record-Version"] = String(op.ifVersion);
    }
    const session = config.token();
    if (session) headers["Authorization"] = `Bearer ${session}`;

    let response;
    try {
      response = await fetch(config.apiUrl(op.path), {
        method: op.method,
        credentials: "same-origin",
        headers,
        body: op.body === null || op.body === undefined ? undefined : JSON.stringify(op.body),
      });
    } catch {
      summary.stopped = true; // still offline: keep the queue and the order
      break;
    }

    if (response.status === 401) {
      summary.stopped = true; // signed out: hold the queue until the next login
      break;
    }
    if (response.ok) {
      const created =
        op.method === "POST" && op.path.split("?")[0] === "/sessions"
          ? await response.json().catch(() => null)
          : null;
      await discard(op.id);
      summary.applied += 1;
      if (created && created.id != null) await adoptLocalSession(created.id);
      continue;
    }
    if (response.status === 404 && op.method === "DELETE") {
      await discard(op.id); // already gone on the server: the goal is met
      summary.applied += 1;
      continue;
    }
    if (response.status >= 500) {
      summary.stopped = true; // ambiguous; retry later instead of piling on
      break;
    }

    const payload = await response.json().catch(() => null);
    const message =
      (payload && typeof payload.detail === "string" && payload.detail) || `Server error ${response.status}`;

    if (response.status === 409 && op.ifVersion !== null && op.ifVersion !== undefined) {
      await saveOp({ ...op, state: "conflict", error: message, attempts: (op.attempts || 0) + 1 });
      summary.conflicts += 1;
      continue;
    }
    await saveOp({ ...op, state: "failed", error: message, attempts: (op.attempts || 0) + 1 });
    summary.failed += 1;
  }

  if (summary.applied || summary.conflicts || summary.failed) broadcast();
  if (summary.applied) {
    window.dispatchEvent(new CustomEvent("fitter:synced", { detail: summary }));
  }
  return summary;
}
