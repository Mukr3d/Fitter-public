"""Two-way sync between two Fitter databases (home server and online server).

Every synced row gets a stable global id (`uid`), an `updated_at` time and a
tombstone when it is deleted. SQLite triggers keep these up to date, so the
normal API code needs no changes. Merging both sides is last-write-wins per
row: the newer change wins, and unique keys (meal name, weight date, favorite)
are merged too. The home server pushes its state to the online server and
applies the answer back, so both end up identical.

Not synced: auth_sessions (logins), client_ops (offline replay ids) and
muscle_groups (same reference list on both servers).
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path

from .db import DB_PATH

SYNC_VERSION = 1

# Dependency order: parents before children. `refs` maps a column to
# (target table, what to do when the target is gone: "drop" the row or set NULL).
TABLE_SPECS: list[dict] = [
    {"name": "users", "refs": {}},
    {"name": "foods", "refs": {"created_by": ("users", "drop")}},
    {"name": "exercises", "refs": {"created_by": ("users", "drop")}},
    {
        "name": "meal_categories",
        "refs": {"user_id": ("users", "drop")},
        "unique": ("user_id", "name"),
        "alias_refs": {"meal_id": "meal_categories"},
    },
    {"name": "routines", "refs": {"user_id": ("users", "drop")}},
    {
        "name": "weight_entries",
        "refs": {"user_id": ("users", "drop")},
        "unique": ("user_id", "date"),
    },
    {
        "name": "exercise_favorites",
        "refs": {"user_id": ("users", "drop"), "exercise_id": ("exercises", "drop")},
        "unique": ("user_id", "exercise_id"),
    },
    {
        "name": "food_entries",
        "refs": {
            "user_id": ("users", "drop"),
            "meal_id": ("meal_categories", "drop"),
            "food_id": ("foods", "null"),
        },
    },
    {
        "name": "routine_exercises",
        "refs": {"routine_id": ("routines", "drop"), "exercise_id": ("exercises", "drop")},
    },
    {
        "name": "workout_sessions",
        "refs": {"user_id": ("users", "drop"), "routine_id": ("routines", "null")},
    },
    {
        "name": "workout_sets",
        "refs": {"session_id": ("workout_sessions", "drop"), "exercise_id": ("exercises", "drop")},
    },
]

SPEC_BY_NAME = {spec["name"]: spec for spec in TABLE_SPECS}


def now_iso() -> str:
    """Timestamp text used for updated_at and deleted_at (UTC, fixed shape)."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _seed_uid(prefix: str, *parts: str) -> str:
    digest = hashlib.sha1("|".join(p.lower() for p in parts).encode("utf-8")).hexdigest()[:20]
    return f"{prefix}:{digest}"


def _backfill_uid(spec: dict, row: sqlite3.Row) -> str:
    name = spec["name"]
    if name == "users":
        return "user:" + str(row["username"]).lower()
    if name == "foods":
        if row["created_by"] is None:
            return _seed_uid("seed-food", row["name"])
        return uuid.uuid4().hex
    if name == "exercises":
        if row["created_by"] is None:
            return _seed_uid("seed-ex", row["name"])
        return uuid.uuid4().hex
    return uuid.uuid4().hex


def _uid_expr(name: str) -> str:
    if name == "users":
        return "'user:' || lower(NEW.username)"
    return "lower(hex(randomblob(16)))"


def _now_sql() -> str:
    return "strftime('%Y-%m-%dT%H:%M:%fZ','now')"


def ensure_sync_schema(db_path: Path | str | None = None) -> None:
    """Add uid / updated_at columns, triggers, tombstones. Safe to run again."""
    path = Path(db_path or DB_PATH)
    conn = sqlite3.connect(str(path), isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=10000")
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("CREATE TABLE IF NOT EXISTS sync_meta (k TEXT PRIMARY KEY, v TEXT)")
        conn.execute(
            "CREATE TABLE IF NOT EXISTS sync_tombstones ("
            "tbl TEXT NOT NULL, uid TEXT NOT NULL, deleted_at TEXT NOT NULL, "
            "PRIMARY KEY (tbl, uid))"
        )
        existing = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        stamp = now_iso()
        for spec in TABLE_SPECS:
            name = spec["name"]
            if name not in existing:
                continue
            columns = {r["name"] for r in conn.execute(f"PRAGMA table_info({name})")}
            if "uid" not in columns:
                conn.execute(f"ALTER TABLE {name} ADD COLUMN uid TEXT")
            if "updated_at" not in columns:
                conn.execute(f"ALTER TABLE {name} ADD COLUMN updated_at TEXT")
            rows = conn.execute(f"SELECT * FROM {name}").fetchall()
            for row in rows:
                changes: dict[str, object] = {}
                if not row["uid"]:
                    changes["uid"] = _backfill_uid(spec, row)
                if not row["updated_at"]:
                    changes["updated_at"] = stamp
                if changes:
                    sets = ", ".join(f"{col} = ?" for col in changes)
                    conn.execute(
                        f"UPDATE {name} SET {sets} WHERE id = ?", (*changes.values(), row["id"])
                    )
            conn.execute(f"CREATE UNIQUE INDEX IF NOT EXISTS ux_{name}_uid ON {name}(uid)")
            suspend_off = "COALESCE((SELECT v FROM sync_meta WHERE k='suspend'),'0') = '0'"
            conn.execute(
                f"CREATE TRIGGER IF NOT EXISTS trg_{name}_ins AFTER INSERT ON {name} "
                f"WHEN {suspend_off} AND (NEW.uid IS NULL OR NEW.updated_at IS NULL) BEGIN "
                f"UPDATE {name} SET uid = COALESCE(uid, {_uid_expr(name)}), "
                f"updated_at = COALESCE(updated_at, {_now_sql()}) WHERE rowid = NEW.rowid; END"
            )
            conn.execute(
                f"CREATE TRIGGER IF NOT EXISTS trg_{name}_upd AFTER UPDATE ON {name} "
                f"WHEN OLD.updated_at IS NEW.updated_at AND {suspend_off} BEGIN "
                f"UPDATE {name} SET updated_at = {_now_sql()} WHERE rowid = NEW.rowid; END"
            )
            conn.execute(
                f"CREATE TRIGGER IF NOT EXISTS trg_{name}_del AFTER DELETE ON {name} "
                f"WHEN OLD.uid IS NOT NULL AND {suspend_off} BEGIN "
                f"INSERT INTO sync_tombstones (tbl, uid, deleted_at) "
                f"VALUES ('{name}', OLD.uid, {_now_sql()}) "
                f"ON CONFLICT(tbl, uid) DO UPDATE SET deleted_at = excluded.deleted_at; END"
            )
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()


def _table_columns(conn: sqlite3.Connection, name: str) -> list[str]:
    cols = [r[1] for r in conn.execute(f"PRAGMA table_info({name})")]
    return [c for c in cols if c not in ("id", "uid", "updated_at")]


def export_data(db_path: Path | str | None = None) -> dict:
    """Full snapshot of every synced table, with integer ids replaced by uids."""
    path = Path(db_path or DB_PATH)
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    try:
        raw: dict[str, list[sqlite3.Row]] = {}
        id_to_uid: dict[str, dict[int, str]] = {}
        for spec in TABLE_SPECS:
            name = spec["name"]
            rows = conn.execute(f"SELECT * FROM {name}").fetchall()
            raw[name] = rows
            id_to_uid[name] = {r["id"]: r["uid"] for r in rows}

        tables: dict[str, list[dict]] = {}
        for spec in TABLE_SPECS:
            name = spec["name"]
            records = []
            for row in raw[name]:
                rec: dict = {"uid": row["uid"], "updated_at": row["updated_at"] or ""}
                for col in row.keys():
                    if col in ("id", "uid", "updated_at"):
                        continue
                    value = row[col]
                    if col in spec["refs"] and value is not None:
                        value = id_to_uid[spec["refs"][col][0]].get(value)
                    rec[col] = value
                records.append(rec)
            tables[name] = records

        tombstones = [
            {"table": r["tbl"], "uid": r["uid"], "deleted_at": r["deleted_at"]}
            for r in conn.execute("SELECT tbl, uid, deleted_at FROM sync_tombstones")
        ]
        return {
            "version": SYNC_VERSION,
            "generated_at": now_iso(),
            "tables": tables,
            "tombstones": tombstones,
        }
    finally:
        conn.close()


def _canonical(rec: dict) -> str:
    return json.dumps(rec, sort_keys=True, separators=(",", ":"))


def _rank(rec: dict) -> tuple[str, str]:
    return (rec.get("updated_at") or "", _canonical(rec))


def merge_exports(a: dict, b: dict) -> dict:
    """Combine two snapshots. Deterministic and symmetric: merge(a, b) == merge(b, a)."""
    # 1) Newest version of each row.
    merged: dict[str, dict[str, dict]] = {}
    for spec in TABLE_SPECS:
        name = spec["name"]
        by_uid: dict[str, dict] = {}
        for source in (a, b):
            for rec in (source.get("tables") or {}).get(name, []):
                uid = rec.get("uid")
                if not uid:
                    continue
                current = by_uid.get(uid)
                if current is None or _rank(rec) > _rank(current):
                    by_uid[uid] = dict(rec)
        merged[name] = by_uid

    # 2) Newest tombstone per row.
    tombstones: dict[tuple[str, str], str] = {}
    for source in (a, b):
        for t in source.get("tombstones", []):
            key = (t["table"], t["uid"])
            if t["deleted_at"] > tombstones.get(key, ""):
                tombstones[key] = t["deleted_at"]

    alive: dict[str, set[str]] = {spec["name"]: set() for spec in TABLE_SPECS}
    aliases: dict[str, dict[str, str]] = {}

    for spec in TABLE_SPECS:
        name = spec["name"]
        records = merged[name]

        # Tombstones: a delete wins over an older copy of the row.
        for uid in list(records):
            deleted_at = tombstones.get((name, uid))
            if deleted_at is None:
                continue
            if deleted_at >= (records[uid].get("updated_at") or ""):
                del records[uid]
            else:
                tombstones.pop((name, uid), None)

        # References must point at a surviving parent row.
        survivors: dict[str, dict] = {}
        for uid, rec in records.items():
            ok = True
            for col, (target, mode) in spec["refs"].items():
                value = rec.get(col)
                if value is None:
                    continue
                if value in aliases.get(target, {}):
                    value = aliases[target][value]
                    rec[col] = value
                if value in alive[target]:
                    continue
                if mode == "null":
                    rec[col] = None
                else:
                    ok = False
                    break
            if ok:
                survivors[uid] = rec

        # Unique keys: keep the newest row, drop (or re-point) the other side's copy.
        unique_cols = spec.get("unique")
        if unique_cols:
            groups: dict[tuple, list[dict]] = {}
            for uid, rec in survivors.items():
                key = tuple(rec.get(col) for col in unique_cols)
                groups.setdefault(key, []).append(rec)
            winners: dict[str, dict] = {}
            dropped: dict[str, str] = {}
            for group in groups.values():
                group.sort(key=_rank, reverse=True)
                winner = group[0]
                winners[winner["uid"]] = winner
                for loser in group[1:]:
                    dropped[loser["uid"]] = winner["uid"]
            survivors = winners
            if dropped:
                aliases.setdefault(name, {}).update(dropped)
                # Point children that used a dropped uid at the kept row.
                for other in TABLE_SPECS:
                    for col, target in (other.get("alias_refs") or {}).items():
                        if target != name:
                            continue
                        for rec in merged[other["name"]].values():
                            if rec.get(col) in dropped:
                                rec[col] = dropped[rec[col]]

        alive[name] = set(survivors)
        merged[name] = survivors

    tables_out = {
        spec["name"]: [merged[spec["name"]][uid] for uid in sorted(merged[spec["name"]])]
        for spec in TABLE_SPECS
    }
    tombstones_out = [
        {"table": tbl, "uid": uid, "deleted_at": deleted_at}
        for (tbl, uid), deleted_at in sorted(tombstones.items())
    ]
    return {
        "version": SYNC_VERSION,
        "generated_at": now_iso(),
        "tables": tables_out,
        "tombstones": tombstones_out,
    }


def apply_export(data: dict, db_path: Path | str | None = None) -> None:
    """Make the local database match a snapshot. Local integer ids are kept."""
    path = Path(db_path or DB_PATH)
    conn = sqlite3.connect(str(path), isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=10000")
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("CREATE TABLE IF NOT EXISTS sync_meta (k TEXT PRIMARY KEY, v TEXT)")
        conn.execute(
            "CREATE TABLE IF NOT EXISTS sync_tombstones ("
            "tbl TEXT NOT NULL, uid TEXT NOT NULL, deleted_at TEXT NOT NULL, "
            "PRIMARY KEY (tbl, uid))"
        )
        conn.execute(
            "INSERT INTO sync_meta (k, v) VALUES ('suspend', '1') "
            "ON CONFLICT(k) DO UPDATE SET v = '1'"
        )
        conn.execute("CREATE TEMP TABLE IF NOT EXISTS keep_uids (uid TEXT PRIMARY KEY)")

        id_maps: dict[str, dict[str, int]] = {}
        for spec in TABLE_SPECS:
            name = spec["name"]
            id_maps[name] = {
                r["uid"]: r["id"] for r in conn.execute(f"SELECT uid, id FROM {name}") if r["uid"]
            }

        for spec in TABLE_SPECS:
            name = spec["name"]
            columns = _table_columns(conn, name)
            records = (data.get("tables") or {}).get(name, [])
            keep: set[str] = {rec["uid"] for rec in records if rec.get("uid")}

            # Remove rows that are gone first: unique keys (meal name, weight date,
            # favorite) would otherwise collide with an incoming row. Children of a
            # removed parent cascade away here and are rebuilt in the next tables.
            conn.execute("DELETE FROM keep_uids")
            conn.executemany(
                "INSERT OR IGNORE INTO keep_uids (uid) VALUES (?)", [(u,) for u in keep]
            )
            conn.execute(
                f"DELETE FROM {name} WHERE uid IS NULL OR uid NOT IN (SELECT uid FROM keep_uids)"
            )
            # Deleting a parent cascades children away, so refresh which ids exist.
            id_maps[name] = {
                r["uid"]: r["id"] for r in conn.execute(f"SELECT uid, id FROM {name}") if r["uid"]
            }

            for rec in records:
                uid = rec.get("uid")
                if not uid:
                    continue
                values: list[object] = []
                for col in columns:
                    if col in spec["refs"]:
                        target = spec["refs"][col][0]
                        ref_uid = rec.get(col)
                        values.append(None if ref_uid is None else id_maps[target].get(ref_uid))
                    else:
                        values.append(rec.get(col))
                existing_id = id_maps[name].get(uid)
                if existing_id is not None:
                    sets = ", ".join(f"{col} = ?" for col in columns)
                    conn.execute(
                        f"UPDATE {name} SET {sets}, updated_at = ? WHERE id = ?",
                        (*values, rec.get("updated_at") or "", existing_id),
                    )
                else:
                    cols_sql = ", ".join(["uid", "updated_at", *columns])
                    marks = ", ".join(["?"] * (len(columns) + 2))
                    cur = conn.execute(
                        f"INSERT INTO {name} ({cols_sql}) VALUES ({marks})",
                        (uid, rec.get("updated_at") or "", *values),
                    )
                    id_maps[name][uid] = int(cur.lastrowid)

        conn.execute("DROP TABLE IF EXISTS temp.keep_uids")

        conn.execute("DELETE FROM sync_tombstones")
        conn.executemany(
            "INSERT INTO sync_tombstones (tbl, uid, deleted_at) VALUES (?, ?, ?)",
            [
                (t["table"], t["uid"], t["deleted_at"])
                for t in data.get("tombstones", [])
                if t.get("table") and t.get("uid") and t.get("deleted_at")
            ],
        )
        conn.execute("UPDATE sync_meta SET v = '0' WHERE k = 'suspend'")
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()
