#!/usr/bin/env bash
# Start Fitter with one command: creates .venv and installs dependencies if
# they are missing, loads .env when present, then runs the server.
#
#   ./scripts/start.sh                        # http://127.0.0.1:8000
#   FITTER_HOST=0.0.0.0 ./scripts/start.sh     # reachable from phones on your network
#   FITTER_PORT=9000 ./scripts/start.sh
#
# Settings can also live in ./.env (FITTER_HOST, FITTER_PORT, FITTER_DB, ...),
# which is read before any of the values below.
set -euo pipefail

cd "$(dirname "$0")/.."

# Read .env first, so FITTER_HOST / FITTER_PORT / FITTER_DB in that file are the
# ones used below. Values with spaces must be quoted, hence the explicit error.
if [ -f .env ]; then
    set -a
    # shellcheck disable=SC1091
    if ! . ./.env; then
        echo "Could not read .env — quote values that contain spaces, e.g. OWNER_NAME='Jane Doe'." >&2
        exit 1
    fi
    set +a
fi

# FITTER_HOST / FITTER_PORT, not HOST / PORT: shells and services often preset
# PORT for their own purposes, which would silently move the app elsewhere.
HOST="${FITTER_HOST:-0.0.0.0}"
PORT="${FITTER_PORT:-8000}"

# Two uvicorn processes writing the same SQLite file is risky, so hold an
# exclusive lock next to the database for as long as the server runs. The lock
# is per database file, so a copy pointed at another FITTER_DB is still allowed.
DB="${FITTER_DB:-data/fitter.db}"
case "$DB" in
    "~"*) DB="$HOME${DB#\~}" ;;
    /*) ;;
    *) DB="$PWD/$DB" ;;
esac
LOCK="$DB.lock"
mkdir -p "$(dirname "$LOCK")"
exec 9>>"$LOCK"
if ! flock -n 9; then
    HOLDER="$(cat "$LOCK" 2>/dev/null || true)"
    echo "Fitter is already running against $DB${HOLDER:+ (pid $HOLDER)}." >&2
    echo "Two copies must not write one database. Stop the running one first:" >&2
    echo "  systemctl --user stop fitter     # if it runs as the background service" >&2
    echo "  Ctrl+C                           # if it runs in a terminal" >&2
    exit 1
fi
echo $$ >"$LOCK"

if [ ! -x .venv/bin/python ]; then
    echo "Creating .venv ..."
    python3 -m venv .venv
fi

if ! .venv/bin/python -c "import fastapi, uvicorn, sqlalchemy, multipart" >/dev/null 2>&1; then
    echo "Installing dependencies ..."
    .venv/bin/pip install --quiet --upgrade pip
    .venv/bin/pip install --quiet -r requirements.txt
fi

echo "Starting Fitter on http://${HOST}:${PORT} (Ctrl+C to stop)"
exec .venv/bin/uvicorn app.main:app --host "$HOST" --port "$PORT"
