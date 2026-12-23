#!/usr/bin/env bash
# Install Fitter as a systemd user service so it starts on boot (and after a
# reboot) without a terminal open, and restarts itself if it crashes.
#
#   ./scripts/install-service.sh     # install, enable and start
#
# The unit runs scripts/start.sh, so .env is still loaded, the venv is still
# created/installed when missing, and the nightly backup job starts with the app.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT="$UNIT_DIR/fitter.service"
UNIT_NAME="fitter.service"

# systemctl --user needs the user's session bus, which non-interactive shells
# sometimes lack even when a desktop session is running.
if [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ] && [ -S "/run/user/$(id -u)/bus" ]; then
    export DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$(id -u)/bus"
fi

mkdir -p "$UNIT_DIR"

# Pick up FITTER_HOST / FITTER_PORT from .env so the URLs printed below are right.
if [ -f "$ROOT/.env" ]; then
    set -a
    # shellcheck disable=SC1091
    . "$ROOT/.env" || echo "Could not read $ROOT/.env; using defaults in the summary." >&2
    set +a
fi

cat > "$UNIT" <<EOF
[Unit]
Description=Fitter fitness tracker
Documentation=file://$ROOT/README.md
# The app is local-only; wait for the network anyway so phones can reach it.
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$ROOT
# start.sh loads .env, prepares .venv if needed, then execs uvicorn, so systemd
# tracks the server process directly. The nightly backup runs inside it.
ExecStart=$ROOT/scripts/start.sh
Restart=always
RestartSec=5
# Give SQLite writes in flight a moment to finish on stop/restart.
TimeoutStopSec=20
Environment=PYTHONUNBUFFERED=1
# Set the bind address here if you don't want 127.0.0.1:8000 (or use .env):
#Environment=FITTER_HOST=0.0.0.0
#Environment=FITTER_PORT=8000

[Install]
WantedBy=default.target
EOF

if [ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null || true)" != "yes" ]; then
    echo "Enabling linger so the service runs before you log in ..."
    loginctl enable-linger "$USER" \
        || echo "Could not enable linger; the service will only start after you log in."
fi

systemctl --user daemon-reload
systemctl --user enable --now "$UNIT_NAME"

sleep 2
if ! systemctl --user is-active --quiet "$UNIT_NAME"; then
    echo "The service is not running. Recent log:" >&2
    journalctl --user -u "$UNIT_NAME" -n 20 --no-pager >&2 || true
    exit 1
fi

echo
echo "Fitter is installed and running:"
systemctl --user --no-pager --lines=0 status "$UNIT_NAME" || true
echo
echo "  open        http://${FITTER_HOST:-127.0.0.1}:${FITTER_PORT:-8000}"
echo "  logs        journalctl --user -u $UNIT_NAME -f"
echo "  stop        systemctl --user stop $UNIT_NAME"
echo "  start       systemctl --user start $UNIT_NAME"
echo "  disable     systemctl --user disable --now $UNIT_NAME   # no longer starts at boot"
echo "  reinstall   ./scripts/install-service.sh                # after moving the project"
