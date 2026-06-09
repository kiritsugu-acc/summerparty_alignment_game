# Aligned

A real-time party game that scores **agreement within a team**, not correctness.
The host defines named groups, players join on their phones and **pick their own
group**, then everyone answers multiple-choice questions. Each round, a group earns
points equal to the size of its **largest cluster of identical answers** — so the
more aligned your team is, the more you score.

Three views, one server:

| View | URL | Runs on |
|------|-----|---------|
| **Player** | `/play` | Each participant's phone |
| **Admin** | `/admin/<key>` | Your laptop (control) |
| **Big screen** | `/present/<key>` | Projector / TV |

The `<key>` is an unguessable token printed in the console at startup. Anyone
with the Admin / Big-screen URL can control the game, so keep them private.
The player URL (`/play`) is open.

## Requirements

- **Node.js 18+** (developed and tested on Node 26).
- macOS / Linux / Windows.
- Native modules: `better-sqlite3` and `@ngrok/ngrok` ship prebuilt binaries for
  most platforms. If `npm install` has to compile from source, you need build
  tools (on macOS: `xcode-select --install`).

## Quick start

```bash
npm install
npm start          # or: node server.js
```

The console prints the player join URL, the room code, and your private
Admin / Big-screen URLs. For example:

```
  Players →    http://192.168.1.42:3000/play
  Admin →      http://192.168.1.42:3000/admin/jEdcdfXereLs
  Big screen → http://192.168.1.42:3000/present/jEdcdfXereLs
```

1. Open the **Admin** URL on your laptop. Build a question bank (a few samples
   are seeded for you) and click **Create session**.
2. Set up your **groups**: the session starts with two editable groups — rename
   them, add more (up to 12, each holding up to 20 players), or delete empty ones.
   You need at least two groups to start.
3. Open the **Big screen** URL on the projector — it shows the QR code + room code.
4. Players scan the QR or go to `/play`, enter the room code + a name, and **pick
   their group**. While waiting in the lobby they can change their name or group.
5. Click **Start game** on Admin. Answer, advance, and watch the animated
   round-by-round results race at the end.

Run the scoring unit tests with:

```bash
npm test
```

## Run with Docker

Lets you spin the game up on any laptop with Docker — no Node toolchain needed.

```bash
# build + run (Compose). HOST_IP must be this laptop's LAN IP so the
# QR / join link point at this machine (a container can't auto-detect it).
HOST_IP=$(ipconfig getifaddr en0) docker compose up --build      # macOS
HOST_IP=$(hostname -I | awk '{print $1}') docker compose up --build   # Linux
```

Then read the **Admin / Big-screen** URLs from the container logs (they include
the unguessable key) and open them on this laptop; players join the `/play` URL
on the same Wi-Fi.

Without Compose:

```bash
docker build -t aligned .
docker run --rm -p 3000:3000 -e HOST_IP=192.168.1.42 -v "$PWD/data:/app/data" aligned
```

Notes:
- **Why `HOST_IP`?** In a container the auto-detected address is the container's
  internal IP, which players can't reach. Set `HOST_IP` to the host laptop's LAN
  IP (the server prints a warning if you forget). Players must be on the same Wi-Fi.
- **Persistence:** the SQLite DB (question bank + crash-resume snapshot) is stored
  in the mounted `./data` volume, so it survives container restarts.
- **Public tunnel instead of LAN:** set `PUBLIC_URL=https://…` (any tunnel you run),
  or `USE_NGROK=1` with `NGROK_AUTHTOKEN=…`. These override `HOST_IP`.
- **Port:** change the host port with `PORT=8080 docker compose up` (maps to 3000 inside).

## Scoring rule

For each question, within each group:

1. Count how many players chose each option. **Players who didn't answer in time
   are excluded** — they don't form their own bucket.
2. The group's score = the size of the **largest single-option cluster**.

Examples (group of 6): 2 picked the same → **2**; 2 vs 2 tie → **2** (ties don't
stack); 3 the same + 1 different → **3**. Scores are cumulative across rounds.
If groups tie for the top total, they are **all** winners.

## Networking: LAN vs public tunnel

### LAN mode (default)

The server detects your laptop's local IPv4 and binds to `0.0.0.0:3000`, so any
device on the **same Wi-Fi** can join via the printed `http://192.168.x.x:3000/play`.

Troubleshooting:
- **Firewall:** allow incoming connections to Node on the port (macOS will prompt
  on first run; on Linux open the port, e.g. `sudo ufw allow 3000`).
- **Client isolation:** some guest/corporate Wi-Fi blocks device-to-device
  traffic. If phones can't reach the laptop, use ngrok mode below.
- Change the port with `PORT=8080 npm start`.

### ngrok mode (players don't need your Wi-Fi)

```bash
export NGROK_AUTHTOKEN=xxxxxxxx        # from https://dashboard.ngrok.com
node server.js --tunnel                # or: USE_NGROK=1 node server.js
```

The server opens an ngrok tunnel and uses the public HTTPS URL for the join
link + QR. The free authtoken is required by ngrok for tunnels.

**Manual fallback** — if you start your own tunnel (ngrok, Cloudflare, etc.),
just paste its URL:

```bash
PUBLIC_URL=https://your-tunnel.example node server.js
```

`PUBLIC_URL` always wins over LAN/ngrok detection, and the QR regenerates to match.

> Note: in tunnel mode the Admin and Big-screen pages are reachable on the public
> internet too, but only via the unguessable `/admin/<key>` and `/present/<key>`
> paths, and the key is also required to issue any control command over the socket.

## Features

- **Reconnection & crash survival.** Each phone stores a token in `localStorage`
  and auto-rejoins its same group after a lock/reload/Wi-Fi drop. Full session
  state is snapshotted to SQLite at the end of every round; if the server is
  killed mid-game, restarting resumes (paused) from the last completed round.
- **Admin-defined groups, player self-select.** The host creates and names the
  groups (up to 12, capacity 20 each); players choose their own group on joining
  and can change name/group while waiting in the lobby. Colors come from a
  color-blind-safe palette, used consistently on phones, the big screen, and the
  final chart.
- **Suspense without spoilers.** Between rounds the big screen shows each group's
  alignment ("4 of 6 agreed!") without revealing which option they chose.
- **Admin recovery controls.** Pause/resume, skip, re-open a closed question,
  kick a player, and move a player between groups. Late joiners after the game
  starts wait in a **join-requests queue** that the host admits (choosing a group).
- **Most-aligned / most-divided** question stats on the final screen.
- **Name hygiene.** Length cap, duplicate de-duplication, light profanity mask.
- **Results export.** Download full session data as **CSV** and **JSON**.

## Project layout

```
server.js            Express + Socket.IO, game loop, LAN/ngrok startup, resume
lib/scoring.js       Pure, unit-tested scoring (largest cluster, cumulative, stats)
lib/db.js            better-sqlite3 schema, question bank, snapshot/resume
lib/groups.js        Color-blind-safe palette, color assignment, capacity
lib/net.js           LAN IP detection, ngrok/PUBLIC_URL resolution, room codes
lib/names.js         Name sanitize / dedupe / profanity filter
public/              admin, play, present pages (vanilla HTML/CSS/JS)
test/scoring.test.js node:test unit tests
data/game.db         SQLite file (auto-created, gitignored)
```

## Environment variables

| Var | Purpose |
|-----|---------|
| `PORT` | HTTP port (default `3000`) |
| `HOST_IP` | LAN IP to advertise in the QR/join URL (set this when running in Docker) |
| `USE_NGROK=1` | Start an ngrok tunnel (same as `--tunnel`) |
| `NGROK_AUTHTOKEN` | ngrok authtoken used when tunneling |
| `PUBLIC_URL` | Manually supplied public base URL (overrides everything) |
| `DB_PATH` | Override the SQLite file location |
