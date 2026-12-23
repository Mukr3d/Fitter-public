/* Local database for the installed app.
 *
 * The phone keeps a full copy of every synced table in IndexedDB, in the same
 * shape the server export uses (uid, updated_at, references as uids). The app
 * reads and writes only this copy, so every screen works without a network.
 * When the server is reachable, appsync.js merges this copy with the server.
 */

import {
  TABLE_SPECS,
  SPEC_BY_NAME,
  canonical,
  mergeSnapshots,
  nowIso,
  stampAfter,
} from "./syncmerge.js";

const DB_NAME = "fitter-local";
const DB_VERSION = 1;
const STORES = ["tables", "tombstones", "meta", "media"];

const state = {
  tables: {},
  tombstones: new Map(),
  media: new Map(),
  seq: 0,
  dirty: false,
  lastSync: "",
};

let dbPromise = null;
let readyPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const name of STORES) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("IndexedDB failed to open"));
    });
  }
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("IndexedDB aborted"));
  });
}

async function put(store, value, key) {
  const db = await openDb();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).put(value, key);
  await txDone(tx);
}

async function remove(store, key) {
  const db = await openDb();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).delete(key);
  await txDone(tx);
}

function loadStore(store) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(store, "readonly");
        const os = tx.objectStore(store);
        const keysReq = os.getAllKeys();
        const valsReq = os.getAll();
        tx.oncomplete = () => resolve({ keys: keysReq.result || [], values: valsReq.result || [] });
        tx.onerror = () => reject(tx.error);
      })
  );
}

export function ready() {
  if (!readyPromise) {
    readyPromise = (async () => {
      for (const spec of TABLE_SPECS) state.tables[spec.name] = new Map();
      const [tablesData, tombsData, metaData, mediaData] = await Promise.all(
        STORES.map((store) => loadStore(store))
      );
      let maxId = 0;
      tablesData.keys.forEach((key, index) => {
        const row = tablesData.values[index];
        if (!row || !row.uid) return;
        const table = String(key).split(":")[0];
        if (!state.tables[table]) state.tables[table] = new Map();
        state.tables[table].set(row.uid, row);
        if (row.id > maxId) maxId = row.id;
      });
      tombsData.keys.forEach((key, index) => {
        state.tombstones.set(String(key).replace("|", "\u0000"), tombsData.values[index]);
      });
      metaData.keys.forEach((key, index) => {
        const value = metaData.values[index];
        if (key === "seq" && value > maxId) maxId = value;
        if (key === "dirty") state.dirty = Boolean(value);
        if (key === "lastSync") state.lastSync = value || "";
      });
      state.seq = maxId;
      for (let i = 0; i < mediaData.keys.length; i += 1) {
        const name = mediaData.keys[i];
        const row = mediaData.values[i];
        if (!row || !row.blob) continue;
        setMediaEntry(name, row.blob, row.size);
      }
    })();
  }
  return readyPromise;
}

/* ---------- small helpers ---------- */

function newUid() {
  const bytes = new Uint8Array(16);
  if (globalThis.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function tableMap(name) {
  if (!state.tables[name]) state.tables[name] = new Map();
  return state.tables[name];
}

export function rows(table) {
  return Array.from(tableMap(table).values());
}

export function rowByUid(table, uid) {
  if (!uid) return null;
  return tableMap(table).get(uid) || null;
}

export function rowById(table, id) {
  const wanted = Number(id);
  for (const row of tableMap(table).values()) if (row.id === wanted) return row;
  return null;
}

export function uidForId(table, id) {
  const row = rowById(table, id);
  return row ? row.uid : null;
}

export function idForUid(table, uid) {
  const row = rowByUid(table, uid);
  return row ? row.id : null;
}

function persistRow(table, row) {
  return put("tables", row, `${table}:${row.uid}`);
}

function persistDelete(table, uid) {
  return remove("tables", `${table}:${uid}`);
}

function persistTombstone(table, uid, deletedAt) {
  return put("tombstones", deletedAt, `${table}|${uid}`);
}

function persistSeq() {
  return put("meta", state.seq, "seq");
}

async function tombstone(table, uid, deletedAt) {
  state.tombstones.set(`${table}\u0000${uid}`, deletedAt);
  await persistTombstone(table, uid, deletedAt);
}

/* ---------- meta ---------- */

export function isDirty() {
  return state.dirty;
}

export function markDirty() {
  if (state.dirty) return;
  state.dirty = true;
  put("meta", true, "dirty").catch(() => {});
}

export function clearDirty() {
  state.dirty = false;
  return put("meta", false, "dirty").catch(() => {});
}

export function lastSync() {
  return state.lastSync;
}

export function setLastSync(value) {
  state.lastSync = value || "";
  return put("meta", state.lastSync, "lastSync").catch(() => {});
}

/* ---------- local writes ---------- */

export async function createRow(table, fields) {
  const spec = SPEC_BY_NAME[table];
  state.seq += 1;
  const uid = newUid();
  const row = { id: state.seq, uid, updated_at: nowIso() };
  for (const col of spec.columns) {
    if (fields[col] !== undefined) row[col] = fields[col];
  }
  tableMap(table).set(uid, row);
  markDirty();
  await persistRow(table, row);
  persistSeq().catch(() => {});
  return row;
}

export async function updateRow(row, table, changes) {
  const spec = SPEC_BY_NAME[table];
  const fields = changes || row;
  for (const col of spec.columns) {
    if (Object.prototype.hasOwnProperty.call(fields, col) && fields !== row) {
      row[col] = fields[col];
    }
  }
  row.updated_at = stampAfter(row.updated_at);
  markDirty();
  await persistRow(table, row);
  return row;
}

function dropRow(table, row, deletedAt) {
  tableMap(table).delete(row.uid);
  const at = deletedAt || stampAfter(row.updated_at);
  state.tombstones.set(`${table}\u0000${row.uid}`, at);
  persistDelete(table, row.uid).catch(() => {});
  persistTombstone(table, row.uid, at).catch(() => {});
}

/** Delete a row and everything that depends on it, like the server's foreign keys. */
export async function deleteRow(table, rowOrUid) {
  const target = typeof rowOrUid === "string" ? rowByUid(table, rowOrUid) : rowOrUid;
  if (!target) return;
  markDirty();
  const at = stampAfter(target.updated_at);
  dropRow(table, target, at);
  for (const spec of TABLE_SPECS) {
    for (const [col, rule] of Object.entries(spec.refs)) {
      const [parent, mode] = rule;
      if (parent !== table) continue;
      for (const child of Array.from(tableMap(spec.name).values())) {
        if (child[col] !== target.uid) continue;
        if (mode === "drop") {
          await deleteRow(spec.name, child);
        } else {
          child[col] = null;
          child.updated_at = stampAfter(child.updated_at);
          await persistRow(spec.name, child);
        }
      }
    }
  }
}

/* ---------- export / merge / apply ---------- */

export function exportSnapshot() {
  const tables = {};
  for (const spec of TABLE_SPECS) {
    const records = [];
    for (const row of tableMap(spec.name).values()) {
      const rec = { uid: row.uid, updated_at: row.updated_at || "" };
      for (const col of spec.columns) {
        rec[col] = row[col] === undefined ? null : row[col];
      }
      records.push(rec);
    }
    records.sort((a, b) => (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0));
    tables[spec.name] = records;
  }
  const tombstones = Array.from(state.tombstones.entries())
    .map(([key, deletedAt]) => {
      const index = key.indexOf("\u0000");
      return { table: key.slice(0, index), uid: key.slice(index + 1), deleted_at: deletedAt };
    })
    .sort((a, b) => {
      if (a.table !== b.table) return a.table < b.table ? -1 : 1;
      if (a.uid !== b.uid) return a.uid < b.uid ? -1 : 1;
      return 0;
    });
  return { version: 1, generated_at: nowIso(), tables, tombstones };
}

/** Make the local copy match a snapshot. Local row ids stay the same when the uid exists. */
export async function applySnapshot(snapshot) {
  const newTables = {};
  const newTombs = new Map();
  let seq = state.seq;
  for (const spec of TABLE_SPECS) {
    const map = new Map();
    for (const rec of (snapshot.tables || {})[spec.name] || []) {
      if (!rec || !rec.uid) continue;
      const existing = state.tables[spec.name]?.get(rec.uid);
      let id = existing ? existing.id : 0;
      if (!id) {
        seq += 1;
        id = seq;
      }
      const row = { id, uid: rec.uid, updated_at: rec.updated_at || "" };
      for (const col of spec.columns) {
        row[col] = rec[col] === undefined ? null : rec[col];
      }
      map.set(rec.uid, row);
    }
    newTables[spec.name] = map;
  }
  for (const t of snapshot.tombstones || []) {
    if (!t || !t.table || !t.uid || !t.deleted_at) continue;
    newTombs.set(`${t.table}\u0000${t.uid}`, t.deleted_at);
  }

  const db = await openDb();
  const tx = db.transaction(["tables", "tombstones", "meta"], "readwrite");
  const tableStore = tx.objectStore("tables");
  const tombStore = tx.objectStore("tombstones");
  tableStore.clear();
  tombStore.clear();
  for (const spec of TABLE_SPECS) {
    for (const row of newTables[spec.name].values()) {
      tableStore.put(row, `${spec.name}:${row.uid}`);
    }
  }
  for (const [key, deletedAt] of newTombs) {
    tombStore.put(deletedAt, key.replace("\u0000", "|"));
  }
  tx.objectStore("meta").put(seq, "seq");
  await txDone(tx);

  state.tables = newTables;
  state.tombstones = newTombs;
  state.seq = seq;
}

/** Merge a server snapshot into local data without losing unsent local edits. */
export function mergeIntoLocal(serverSnapshot) {
  return mergeSnapshots(exportSnapshot(), serverSnapshot);
}

/* ---------- media (custom exercise images) ---------- */

function setMediaEntry(name, blob, size) {
  const old = state.media.get(name);
  if (old && old.url && typeof URL !== "undefined" && URL.revokeObjectURL) {
    URL.revokeObjectURL(old.url);
  }
  let url = "";
  if (typeof URL !== "undefined" && URL.createObjectURL) {
    try {
      url = URL.createObjectURL(blob);
    } catch {
      url = "";
    }
  }
  state.media.set(name, { blob, size: size || blob.size || 0, url });
}

export function mediaUrl(path) {
  if (!path) return null;
  const name = String(path).replace(/^\/?media\//, "");
  const entry = state.media.get(name);
  return entry ? entry.url || null : null;
}

export async function putMedia(name, blob) {
  setMediaEntry(name, blob, blob.size || 0);
  await put("media", { name, blob, size: blob.size || 0, type: blob.type || "" }, name);
}

export async function removeMedia(name) {
  const old = state.media.get(name);
  if (old && old.url && typeof URL !== "undefined" && URL.revokeObjectURL) {
    URL.revokeObjectURL(old.url);
  }
  state.media.delete(name);
  await remove("media", name);
}

export function mediaEntries() {
  return Array.from(state.media.entries()).map(([name, entry]) => ({ name, size: entry.size }));
}

export function mediaBlob(name) {
  const entry = state.media.get(name);
  return entry ? entry.blob : null;
}

export function mediaNameForImage(filename) {
  return `exercises/${filename}`;
}

export { canonical, mergeSnapshots };
