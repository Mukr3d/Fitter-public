"""Nightly SQLite backups with rotation.

A daemon thread copies data/fitter.db through SQLite's online backup API into
data/backups/fitter-YYYYmmdd-HHMMSS.db.gz once a day, then deletes the oldest
archives beyond the retention limit. Safe while the app is running: the backup
API takes a consistent snapshot instead of copying a file mid-write.

Environment:
  BACKUP_ENABLED=0   turn the nightly job off
  BACKUP_DIR=...     where archives go (default data/backups)
  BACKUP_KEEP=14     how many archives to keep
  BACKUP_HOUR=3      local hour of the daily run
"""

import gzip
import logging
import os
import shutil
import sqlite3
import threading
import time
from datetime import datetime, timedelta
from pathlib import Path

from .db import DB_PATH

logger = logging.getLogger("fitter.backup")

ROOT = Path(__file__).resolve().parent.parent
PREFIX = "fitter-"


def _settings() -> tuple[Path, int]:
    directory = Path(os.getenv("BACKUP_DIR", str(ROOT / "data" / "backups"))).expanduser()
    keep = max(1, int(os.getenv("BACKUP_KEEP", "14")))
    return directory, keep


def list_backups(directory: Path | None = None) -> list[Path]:
    """Archives, newest last."""
    directory, _ = _settings() if directory is None else (directory, 0)
    if not directory.is_dir():
        return []
    return sorted(directory.glob(f"{PREFIX}*.db.gz"))


def backup_once(directory: Path | None = None, keep: int | None = None) -> Path:
    """Write one snapshot now and prune old ones. Returns the new archive."""
    configured_dir, configured_keep = _settings()
    directory = directory or configured_dir
    keep = configured_keep if keep is None else max(1, keep)
    directory.mkdir(parents=True, exist_ok=True)

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    archive = directory / f"{PREFIX}{stamp}.db.gz"
    while archive.exists():  # two runs in the same second
        time.sleep(1)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        archive = directory / f"{PREFIX}{stamp}.db.gz"

    staging = directory / f".staging-{stamp}.db"
    source = sqlite3.connect(str(DB_PATH))
    target = sqlite3.connect(str(staging))
    try:
        source.backup(target)
    finally:
        target.close()
        source.close()

    try:
        with staging.open("rb") as raw, gzip.open(archive, "wb") as packed:
            shutil.copyfileobj(raw, packed)
    finally:
        staging.unlink(missing_ok=True)

    for old in list_backups(directory)[:-keep]:
        old.unlink(missing_ok=True)

    logger.info("Database backed up to %s", archive)
    return archive


def _seconds_until(hour: int) -> float:
    now = datetime.now()
    target = now.replace(hour=hour % 24, minute=0, second=0, microsecond=0)
    if target <= now:
        target += timedelta(days=1)
    return (target - now).total_seconds()


def start_scheduler() -> None:
    """Run a backup at BACKUP_HOUR every day until the process exits."""
    if os.getenv("BACKUP_ENABLED", "1") == "0":
        logger.info("Nightly backups disabled (BACKUP_ENABLED=0)")
        return
    hour = int(os.getenv("BACKUP_HOUR", "3"))

    def loop() -> None:
        while True:
            delay = _seconds_until(hour)
            logger.info("Next database backup in %.1f hours", delay / 3600)
            time.sleep(delay)
            try:
                backup_once()
            except Exception:  # never let a failed backup kill the thread
                logger.exception("Scheduled database backup failed")

    threading.Thread(target=loop, name="fitter-backup", daemon=True).start()
