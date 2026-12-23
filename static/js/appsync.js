/* Two-way sync between the phone's local database and a Fitter server.
 *
 * When the phone can reach the server (same Wi-Fi, or the online copy over the
 * internet), the app sends its full snapshot to /api/sync/merge. The server
 * merges it with its own data (newest change wins per row), stores the result
 * and sends it back. The phone merges that answer with any local change made
 * while the request was running, then stores it. Custom exercise images are
 * copied both ways too. The sync is protected by the sync code (SYNC_TOKEN).
 */

import * as config from "./config.js";
import * as db from "./localdb.js";
import { mergeSnapshots, nowIso } from "./syncmerge.js";

const TIMEOUT_MS = 25000;
const PERIOD_MS = 30000;

const state = {
  running: null,
  error: "",
  offline: typeof navigator !== "undefined" ? !navigator.onLine : false,
  syncing: false,
  nextAttempt: 0,
};
let timer = null;
let started = false;
let writeTimer = null;

function emit() {
  if (typeof window === "undefined") return;
  const counts = summary();
  window.dispatchEvent(new CustomEvent("fitter:queue-changed", { detail: counts }));
  window.dispatchEvent(new CustomEvent("fitter:sync-status", { detail: status() }));
}

export function status() {
  return {
    syncing: state.syncing,
    error: state.error,
    offline: state.offline,
    dirty: db.isDirty(),
    lastSync: db.lastSync(),
    server: config.serverUrl(),
    hasServer: Boolean(config.serverUrl()),
    hasToken: Boolean(config.syncToken()),
  };
}

export function summary() {
  return {
    pending: db.isDirty() ? 1 : 0,
    conflicts: 0,
    failed: 0,
    offline: state.offline,
    error: state.error,
    syncing: state.syncing,
  };
}

async function fetchTimed(url, options) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(t);
  }
}

function encodeMediaName(name) {
  return String(name)
    .split("/")
    .map(encodeURIComponent)
    .join("/");
}

async function fail(message, { offline = false } = {}) {
  state.error = message;
  if (offline) state.offline = true;
  state.nextAttempt = Date.now() + 20000;
  emit();
  return { error: message, offline, dismissed: false };
}

async function doSync() {
  const server = config.serverUrl();
  if (!config.isApp()) return { error: "Sync runs in the installed app only." };
  if (!server) return await fail("Enter the server address on the sign-in screen.");
  const token = config.syncToken();
  if (!token) return await fail("Enter the sync code in Settings to turn on sync.");

  state.syncing = true;
  emit();

  let res;
  try {
    res = await fetchTimed(`${server}/api/sync/merge`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Sync-Token": token },
      body: JSON.stringify(db.exportSnapshot()),
    });
  } catch {
    state.syncing = false;
    return await fail("Server not reachable. Changes stay on this device and sync when it is.", {
      offline: true,
    });
  }

  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    const detail =
      (payload && typeof payload.detail === "string" && payload.detail) ||
      `Server error ${res.status}`;
    state.syncing = false;
    if (res.status === 401) return await fail("Bad sync code. Check the sync code in Settings.");
    if (res.status === 403) {
      return await fail("Sync is off on the server. Set SYNC_TOKEN in the server .env and restart.");
    }
    return await fail(detail);
  }

  let merged;
  try {
    merged = await res.json();
  } catch {
    state.syncing = false;
    return await fail("The server did not answer with sync data.");
  }
  if (!merged || typeof merged.tables !== "object") {
    state.syncing = false;
    return await fail("The server did not answer with sync data.");
  }

  // Keep any change made on the phone while the request was running.
  const latestLocal = db.exportSnapshot();
  const combined = mergeSnapshots(latestLocal, merged);
  await db.applySnapshot(combined);
  await db.clearDirty();
  state.error = "";
  state.offline = false;
  state.nextAttempt = 0;

  // Images: upload new local files, download files this phone does not have.
  try {
    const indexRes = await fetchTimed(`${server}/api/sync/media`, {
      headers: { "X-Sync-Token": token },
    });
    if (indexRes.ok) {
      const indexData = await indexRes.json();
      const serverFiles = new Map(
        (indexData.files || []).map((f) => [f.name, Number(f.size) || 0])
      );
      const localFiles = new Map(db.mediaEntries().map((f) => [f.name, f.size]));
      for (const [name, size] of localFiles) {
        if (serverFiles.has(name) && serverFiles.get(name) === size) continue;
        const blob = db.mediaBlob(name);
        if (!blob) continue;
        try {
          const putRes = await fetchTimed(
            `${server}/api/sync/media/${encodeMediaName(name)}`,
            { method: "POST", headers: { "X-Sync-Token": token }, body: blob }
          );
          if (!putRes.ok) continue;
        } catch {
          /* try again next sync */
        }
      }
      for (const [name, size] of serverFiles) {
        if (localFiles.has(name) && localFiles.get(name) === size) continue;
        if (localFiles.has(name) && !serverFiles.has(name)) continue;
        if (localFiles.has(name) && localFiles.get(name) !== size && state.error === "") {
          // A local file was uploaded above; do not replace it with an older copy.
          continue;
        }
        try {
          const getRes = await fetchTimed(
            `${server}/api/sync/media/${encodeMediaName(name)}`,
            { headers: { "X-Sync-Token": token } }
          );
          if (!getRes.ok) continue;
          const blob = await getRes.blob();
          await db.putMedia(name, blob);
        } catch {
          /* try again next sync */
        }
      }
    }
  } catch {
    /* data sync worked; media can catch up next time */
  }

  await db.setLastSync(nowIso());
  state.syncing = false;
  emit();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("fitter:synced", { detail: { applied: 1, source: "app" } }));
  }
  return { ok: true };
}

export function syncNow({ force = false } = {}) {
  if (!config.isApp()) return Promise.resolve({ offline: true });
  if (state.running) return state.running;
  if (!force && Date.now() < state.nextAttempt) {
    return Promise.resolve({ error: state.error, skipped: true });
  }
  state.running = doSync()
    .catch((err) => fail(err && err.message ? err.message : "Sync failed"))
    .finally(() => {
      state.running = null;
      state.syncing = false;
      emit();
    });
  return state.running;
}

function maybeSync() {
  if (!config.isApp()) return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  if (state.running) return;
  const last = Date.parse(db.lastSync() || "");
  const fresh = Number.isFinite(last) && Date.now() - last < 5 * 60 * 1000;
  if (!db.isDirty() && !state.error && fresh) return;
  syncNow();
}

export function init() {
  if (started || !config.isApp()) return;
  started = true;
  window.addEventListener("online", () => {
    state.offline = false;
    state.nextAttempt = 0;
    syncNow({ force: true });
  });
  window.addEventListener("offline", () => {
    state.offline = true;
    emit();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") maybeSync();
  });
  window.addEventListener("fitter:local-write", () => {
    clearTimeout(writeTimer);
    writeTimer = setTimeout(() => syncNow(), 1800);
  });
  timer = setInterval(maybeSync, PERIOD_MS);
  // First sync shortly after the app opens, so fresh server data shows up.
  setTimeout(() => syncNow(), 600);
}

export function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  started = false;
}
