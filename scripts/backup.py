#!/usr/bin/env python3
"""Back up the Fitter SQLite database now, pruning old archives.

    .venv/bin/python scripts/backup.py            # keep the configured count
    .venv/bin/python scripts/backup.py --keep 30
    .venv/bin/python scripts/backup.py --dir /mnt/usb/fitter-backups
"""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.backup import backup_once  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Back up data/fitter.db")
    parser.add_argument("--keep", type=int, default=None, help="archives to keep (default 14)")
    parser.add_argument("--dir", type=Path, default=None, help="destination directory")
    args = parser.parse_args()

    archive = backup_once(directory=args.dir, keep=args.keep)
    print(archive)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
