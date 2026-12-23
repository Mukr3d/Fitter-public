# Fitter — self-hosted family fitness tracker

A self-hosted fitness app for one household. It tracks workouts and routines, food and
macros, weight and body measurements, and progress charts, with an exercise library
and muscle map.

This public copy has no real user data. On first start it creates a fresh database with
the built-in food and exercise library and your own owner account.

- **One SQLite file.** No Docker, no database server, no cloud account.
- **Multi-user.** One owner account plus as many family members as you like. Each person
  sees only their own data.
- **Works offline.** The Android app keeps a full copy of the data on the phone. The
  browser app works offline after the first visit.
- **Two-way sync.** Phone, home server and an optional online copy merge their data.
- **No build step.** Plain Python (FastAPI) and plain HTML/CSS/ES modules.

---

## Download the Android app

**[Download Fitter APK](https://github.com/Mukr3d/Fitter-public/raw/main/mobile/Fitter-debug.apk)** (about 12 MB)

The file also lives in this repository at `mobile/Fitter-debug.apk`.
It is a debug build, signed with a development key. Good for family use, not for the
Play Store.

1. Copy the APK to the phone, open it, and allow installs from this source.
2. On first start, type the server address (for example `http://192.168.1.50:8000`)
   and the **sync code** (`SYNC_TOKEN` from the server's `.env`).
3. Sign in once while the server is reachable. The app copies all data to the phone.
4. After that the app works fully offline: every screen, food, weigh-ins, workouts,
   routines, photos, and account settings. It syncs both ways automatically when the
   server is reachable, or from **Settings → Offline & sync → Sync now**.

The sync code must be set on the server first:

```bash
python3 -c "import secrets; print(secrets.token_urlsafe(32))"   # make a code
# put it in .env as SYNC_TOKEN='...' and restart the server
```

### Build the APK yourself

You need Node 20+, a full JDK 21 (not only the Java runtime), and the Android SDK.

```bash
cd mobile
npm install                  # first time only
npx cap sync android         # copy static/ into the app after any UI change
cd android
./gradlew assembleDebug
```

Output: `mobile/android/app/build/outputs/apk/debug/app-debug.apk`.
After any change in `static/`, run `npx cap sync android` again before building.

---

## What you need

| | |
| --- | --- |
| A computer that stays on | Linux (tested), on the same network as your phones |
| Python 3.10+ | check with `python3 -V` |
| Disk | about 200 MB (project + virtualenv); your data grows from there |

The nightly backup and the start-on-boot service are Linux/systemd features. The app
itself runs anywhere Python runs.

## Install on your server

Replace `friend` and the path with your own. The folder must belong to the user that
runs Fitter, and never run the scripts with `sudo`.

```bash
# 1) get the project (or copy the folder)
git clone https://github.com/Mukr3d/Fitter-public.git
cd Fitter
chmod +x scripts/*.sh

# 2) create your settings and edit them
cp .env.example .env
nano .env          # set OWNER_PASSWORD; set FITTER_HOST=0.0.0.0 to use it from phones

# 3) start it (creates .venv and installs 4 packages on first run)
./scripts/start.sh

# 4) start on boot and keep it running (do this once it works)
./scripts/install-service.sh
```

Open `http://127.0.0.1:8000` on the server, or `http://<server-ip>:8000` from a phone
or laptop on the same network (find the IP with `ip -4 addr`).

Sign in with `OWNER_USERNAME` / `OWNER_PASSWORD` from `.env`. The owner is created only
on the first start. If `OWNER_PASSWORD` is empty, a random password is written to
`data/owner-password.txt`.

### Settings in `.env`

Copy `.env.example` to `.env`. Never commit the real `.env` or `data/`.

| Variable | What it does |
| --- | --- |
| `OWNER_USERNAME`, `OWNER_PASSWORD`, `OWNER_NAME` | Owner account, used only on the first start |
| `FITTER_HOST` | `127.0.0.1` = this computer only; `0.0.0.0` = phones on your network |
| `FITTER_PORT` | Port for the app, default `8000` |
| `COOKIE_SECURE` | `1` only with HTTPS; on plain `http://` it must be `0` |
| `FITTER_DB` | Optional path for the database file |
| `SYNC_TOKEN` | Long random text. Turns on sync and is the app's sync code |
| `SYNC_REMOTE` | Home server only: the online address, e.g. `https://fitter.example.com` |

Quote any value with a space, for example `OWNER_NAME='Jane Doe'`.

### Service commands

```bash
systemctl --user status fitter         # is it running?
journalctl --user -u fitter -f         # live log (app + backups)
systemctl --user restart fitter        # after a .env change or code update
systemctl --user stop fitter           # stop it
systemctl --user disable --now fitter  # stop it and stop starting at boot
./scripts/install-service.sh           # install again after moving the folder
```

Only one copy may write one database. A hand-started copy is refused while the service
runs: stop the service first.

## Open it from phones and tablets

1. Set `FITTER_HOST=0.0.0.0` in `.env`.
2. Allow the port in the firewall, if one is on:

```bash
sudo ufw allow 8000/tcp          # Debian/Ubuntu
```

3. Restart the app, then open `http://<server-ip>:8000`.

Notes:

- `COOKIE_SECURE=1` on plain `http://` makes every login fail. Keep it `0` until you
  have HTTPS.
- In a phone browser the offline cache only runs on `https://` or `localhost`. On
  plain `http://192.168.…` the app still works, but offline caching stays off. Use the
  Android app for offline use.
- There is no sign-up page. The owner creates family accounts.

## Adding family members

Sign in as the owner → **Settings → Add a family member**. Everyone gets their own
password and separate data. Members can change their own password. The owner can reset
a password or delete an account.

## Offline use in the browser

When the page is served over `https://` or `localhost`:

- **Reading.** Screens you have opened stay in the browser's IndexedDB and show with a
  blue bar when the server cannot be reached.
- **Writing.** Food, weigh-ins and workout sets are queued on the device and send
  automatically when the connection returns. A yellow bar counts what is waiting.
- **Workouts.** You can start a workout offline, add exercises, log sets and use the
  rest timer. The start gets its real id on the server when it syncs.
- **No double logging.** Each queued change has its own id. The server remembers what
  it applied for 14 days, so a resend is not logged twice.
- **Conflicts.** If a record changed elsewhere, the server refuses the old edit and it
  waits in Settings as *needs review*. Choose **Keep mine** or **Discard**.

## Online copy + two-way sync

Keep the home server and add a second Fitter copy on a VPS so family can open the app
from anywhere. Both copies merge their data with each other.

The example uses a DigitalOcean Droplet (Basic, $12/month, Ubuntu 24.04) and **Caddy**
for free HTTPS. Any VPS with Ubuntu works the same way.

**1. Create the server and a domain.** Make the Droplet, then point a domain name
(for example `fitter.example.com`) at its IP with an `A` record.

**2. Copy the project** from home, without your local data or settings:

```bash
rsync -av --exclude .venv --exclude data --exclude .env --exclude .git ./ \
  friend@SERVER_IP:~/Fitter/
```

**3. Prepare the server** as `friend`:

```bash
sudo apt update
sudo apt install -y python3-venv caddy rsync
sudo ufw allow OpenSSH
sudo ufw allow 80,443/tcp
sudo ufw enable
cd ~/Fitter
chmod +x scripts/*.sh
cp .env.example .env
nano .env
```

Set in the server's `.env`:

```ini
OWNER_USERNAME=admin
OWNER_PASSWORD='a-strong-password'
FITTER_HOST=127.0.0.1
FITTER_PORT=8000
COOKIE_SECURE=1
SYNC_TOKEN='the-same-long-random-text-as-home'
```

`FITTER_HOST=127.0.0.1` keeps Fitter private; only Caddy on the same server reaches
it. Do not open port 8000 in the firewall. Start the service:

```bash
./scripts/install-service.sh
```

**4. Give it HTTPS with Caddy.** Edit `/etc/caddy/Caddyfile`:

```
fitter.example.com {
    reverse_proxy 127.0.0.1:8000
}
```

Then reload and check:

```bash
sudo systemctl reload caddy
curl -I https://fitter.example.com     # should show HTTP/2 200
```

Caddy gets and renews the certificate by itself.

**5. Sync the home server with the online copy.** In the home `.env`:

```ini
SYNC_TOKEN=the-same-long-random-text
SYNC_REMOTE=https://fitter.example.com
```

Restart the home server. When it has internet, run:

```bash
.venv/bin/python scripts/sync.py
```

This sends home data to the online server, merges it (newest change per item wins),
and stores the merged result on both sides. Custom exercise photos are copied too. If
the online server cannot be reached, nothing changes.

**Sync rules:**

- **Newest change wins** per record. If the same record changed on both sides, the
  later change is kept on both.
- **Deletes sync too.** A deleted food log or workout is deleted on the other side.
- **Logins do not sync.** Sign in on each server separately. A changed password
  replaces the older one on both after the next sync.
- **Same code version** on both servers when you sync, after an update.
- Keep `SYNC_TOKEN` secret. The online copy refuses sync without it.

**Phones:** in **Settings → Offline & sync**, use the home address at home
(`http://192.168.1.50:8000`) and change it to `https://fitter.example.com` when away.
Keep the same sync code and press **Sync now**.

### Optional: WireGuard VPN

For a private tunnel to the server, install WireGuard on the VPS
(`sudo apt install -y wireguard`), create `/etc/wireguard/wg0.conf` with an address
like `10.8.0.1/24`, enable IP forwarding, open UDP port 51820, and add one `[Peer]`
block per device. The WireGuard app on the phone reads the client config or a QR code.
Skip this if HTTPS with Caddy is enough.

## Backup and restore

Fitter backs up its database by itself: once a day at 03:00 local time it writes
`data/backups/fitter-YYYYmmdd-HHMMSS.db.gz` and keeps the newest 14 archives.

```bash
.venv/bin/python scripts/backup.py     # back up right now (app can stay running)
ls -1 data/backups
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `BACKUP_KEEP` | `14` | Number of archives to keep |
| `BACKUP_HOUR` | `3` | Local hour of the daily run |
| `BACKUP_DIR` | `data/backups` | Where archives go |
| `BACKUP_ENABLED` | `1` | Set to `0` to turn backups off |

For a copy on another disk or machine, include uploaded images too:

```bash
tar czf fitter-full-$(date +%F).tgz data/fitter.db data/media/
```

### Restore

1. Stop the app (`systemctl --user stop fitter`, or `Ctrl+C`).
2. Replace the database and start again:

```bash
mv data/fitter.db data/fitter.db.broken
rm -f data/fitter.db-wal data/fitter.db-shm
gzip -dc data/backups/fitter-20261208-030000.db.gz > data/fitter.db
./scripts/start.sh
```

## Check that an install is healthy

With the app running:

```bash
.venv/bin/python scripts/smoke_test.py http://127.0.0.1:8000 admin 'your-password'
.venv/bin/python scripts/offline_check.py http://127.0.0.1:8000 admin 'your-password'
```

`smoke_test.py` checks login, profile, weigh-ins, food maths, the exercise library,
routines, workouts, stats, calendar and data isolation between users.
`offline_check.py` checks queued-write replay and conflict rejection using a temporary
account that it deletes. Both scripts take the server address, owner username and
owner password as arguments.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `Address already in use` | The port is busy. Set another `FITTER_PORT` in `.env` |
| `Fitter is already running against …` | One copy per database. Stop the service or the other terminal |
| `Could not read .env` | A value has a space. Quote it: `OWNER_NAME='Jane Doe'` |
| Phone cannot connect | Set `FITTER_HOST=0.0.0.0`, open the port in the firewall, use the same Wi-Fi |
| Login fails from a phone, works locally | `COOKIE_SECURE=1` on plain `http://`. Set it to `0` |
| App says "Bad sync code" | The code in the app must equal `SYNC_TOKEN` in the server `.env` |
| App says "Sync is off on the server" | `SYNC_TOKEN` is empty on the server. Set it and restart |
| Sync fails with HTTP 401 | The two servers have different `SYNC_TOKEN` values |
| Sync fails with HTTP 404 | The online copy is older than the sync feature. Update its files |
| Service will not start | `journalctl --user -u fitter -n 50 --no-pager` |
| Blank or missing exercise photos | `.venv/bin/python scripts/fetch_exercise_images.py` (needs internet) |
| `Permission denied` on `data/` or `.venv` | The folder belongs to another user. `sudo chown -R <you>:<you> /path/to/Fitter` |
| `Failed to connect to bus` with `systemctl --user` | You ran it with `sudo`. Run it as your normal user |
| `database is locked` after a crash | Stop the app, `rm -f data/fitter.db-wal data/fitter.db-shm`, start again |
| Forgot the owner password | Reset it from another owner/member account, or restore a backup |
| Gradle build fails with `JAVA_COMPILER` | Install a full JDK 21, not only the Java runtime |

## Project layout

```
app/
  main.py        FastAPI app, startup seeding, owner bootstrap, static/media mounts
  db.py          SQLite engine and session factory (data/fitter.db)
  models.py      users, sessions, weight, foods, meals, exercises, routines, workouts
  calc.py        BMR, TDEE, macro targets, 1RM estimates
  security.py    scrypt password hashing, session tokens
  seed.py        muscle groups, starter foods, exercise library
  backup.py      nightly compressed database backups and rotation
  sync.py        sync columns, tombstones, merge and apply
  routers/       auth, profile, nutrition, library, workouts, stats, admin, sync
static/
  index.html, css/app.css, manifest, sw.js, icons/, img/
  js/            app shell, router, api client, UI kit, views/
                 localdb.js, localapi.js, appsync.js  phone local database and sync
                 offline.js  browser read cache and write queue
mobile/
  Fitter-debug.apk        ready-to-install Android app
  capacitor.config.json   app id, name, web folder
  android/                native Android project
scripts/
  start.sh            start the server (creates .venv if needed)
  install-service.sh  install the systemd user service
  sync.py             sync home server with the online server
  backup.py           back up now
  smoke_test.py       end-to-end API checks
  offline_check.py    offline queue checks
  fetch_exercise_images.py, make_icons.py
.env.example     settings template; copy to .env
data/            runtime database, backups, uploaded media (not in git)
```

## Images and credits

- Exercise photos: [free-exercise-db](https://github.com/yuhonas/free-exercise-db),
  public domain (The Unlicense).
- Muscle plate: OpenStax *Anatomy and Physiology*, CC BY 4.0, via
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Muscles_front_and_back.svg).
- Font: Space Grotesk (SIL Open Font License).

Credits also appear in the app under **Settings → Image credits**. Custom exercises can
have their own image uploaded from the exercise dialog.

## License

Copyright (C) 2026 Mukr3d.

The project code and documentation are released under the GNU Affero General Public License
version 3 (AGPL-3.0). See [LICENSE](LICENSE).

If you run a changed copy as a network service, the AGPL requires you to offer its source
code to the people who use it.

This license does not replace the licenses of the images and the font listed above.

## Not built yet

- Export of your own data as a download.
- Achievements, reminders and push notifications.
