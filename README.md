# Table Tennis Online

A 3D table tennis game for two players in the browser. Send a friend a link,
move your paddle with the mouse or a finger, first to 11 wins. There is also a
practice mode against the computer.

**Play it:** <https://richik-p.github.io/TableTennisOnline/>. That copy is
on GitHub Pages and has the computer opponent; playing another person over
the internet starts working there once the match server is hosted (see
[Put it online](#put-it-online)).

- Design and netcode: [SPEC.md](SPEC.md)
- Build log: [TASKS.md](TASKS.md)

## Run it

Needs Node 18 or newer.

```bash
npm install
```

```bash
npm start
```

Open <http://localhost:3000>.

## Play with someone

- **On one computer:** open the page in two windows. Choose **Play a friend**
  in one and open the invite link in the other.
- **On the same Wi-Fi or network:** `npm start` prints the address other
  devices can use, for example `http://192.168.1.20:3000`. Choose **Play a
  friend** and send the invite link: when you have the page open on
  `localhost`, the link is written with that network address so it works on
  the other device. Your firewall has to allow the port.
- **Over the internet:** the server has to run somewhere both of you can
  reach. See [Put it online](#put-it-online).

Settings (environment variables):

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `HOST` | `0.0.0.0` | Address to bind |
| `POINTS` | `11` | Points needed to win a game |
| `LAG_MS` | `0` | Adds this delay to every message in each direction, to feel what a bad connection is like |
| `MAX_CLIENTS` | `1000` | Connections accepted at once; more are turned away |

## How to play

- **Move** the mouse, or drag a finger, to move your paddle. The ball is hit
  automatically when it reaches the paddle after bouncing on your side.
- **Swing up** through the ball for a faster, deeper shot. **Swing sideways**
  to aim. A still paddle gives a safe return; pulling down plays a short one.
- Meet the ball with the **middle** of the paddle. Off the rim it sprays wide,
  flies long, or drops into the net.
- **Click**, tap or press **Space** to serve. The ball follows your paddle
  sideways before you serve.
- First to 11, win by 2. Serve changes every two points.
- **Screen: retro / sharp** on the menu switches between the pixelated
  old-console picture and a full-resolution one. The page remembers it.

Modes: **Quick match** pairs you with the next player who asks, **Play a
friend** gives you a 4-letter code and an invite link, and **Easy / Medium /
Hard** start a practice game against the computer.

Online extras:

- **Reactions.** The speech-bubble button, or the keys **1–4**, send "Nice
  shot!", "Oops!", "Wow!" or "Good game" to your opponent.
- **Dropped connections.** If your connection drops, or you reload the page,
  the game reconnects by itself and the point is replayed. Your seat is held
  for 15 seconds; your opponent sees a countdown. Pressing Leave ends the match
  straight away.

## Put it online

There are two parts: the **page** (plain files) and the **match server** (the
Node process that pairs players and keeps score over a WebSocket). Playing the
computer needs only the page. Playing another person needs the match server.

### Option A: one host for everything

Any host that runs Node and allows WebSockets can serve both from one
process.

- Build command: `npm ci --omit=dev`
- Start command: `npm start`
- Health check: `GET /healthz` answers `ok`
- The server reads its port from `PORT`. Behind HTTPS the page switches to
  `wss://` by itself. On `SIGTERM` it closes its connections and exits.

The quickest way is [Render](https://render.com), which has a free plan and
reads `render.yaml` from this repository:

1. Open
   <https://render.com/deploy?repo=https://github.com/richik-p/TableTennisOnline>
   and sign in (signing in with GitHub works).
2. Confirm the service it proposes. When the build finishes, Render shows the
   address, something like `https://table-tennis-online.onrender.com`.

That address is the whole game: open it, choose **Play a friend** and send the
link. The free plan puts the server to sleep after a quiet spell, so the first
visit after a break takes up to a minute to load. This blueprint has not been
tried on a Render account yet.

Or use the `Dockerfile`:

```bash
docker build -t table-tennis-online .
```

```bash
docker run --rm -p 3000:3000 table-tennis-online
```

All match state is held in memory in that one process, so run a single
instance; restarting it ends the games in progress.

### Option B: the page on GitHub Pages

GitHub Pages serves files only, so it can host the page but not the match
server. The **Pages** workflow in this repository builds and publishes the
page on every push to `main`.

1. Make `main` the default branch (Settings → General → Default branch).
   GitHub only lets the default branch publish to Pages.
2. Settings → Pages → Source: **GitHub Actions**.
3. Run the **Pages** workflow (Actions → Pages → Run workflow), or push to
   `main`. The game is then at `https://<your-user>.github.io/<repository>/`.

Published like that, the page offers the computer opponent only. To add
online play:

4. Host the match server as in option A and note its address, for example
   `https://table-tennis-online.onrender.com`.
5. Settings → Secrets and variables → Actions → Variables → new variable
   `GAME_SERVER_URL` with that address. Run the **Pages** workflow again.

The published page now connects to that server for quick matches and invite
links. Free hosts put an idle server to sleep; the page shows "Waking the game
server" and keeps trying for up to 75 seconds instead of failing.

To build the same copy by hand (into `dist/`):

```bash
GAME_SERVER_URL=https://your-server.example npm run build:static
```

Leave `GAME_SERVER_URL` out for a practice-only copy.

## Tests

```bash
npm test
```

Runs the unit tests (physics, shot solving, scoring), the protocol tests
(socket clients playing through the real server, including every reconnect
case) and a check of the copy built for GitHub Pages. GitHub Actions runs the
same command on every push.

```bash
npm run test:browser
```

Opens two headless Chromium pages, joins them to one room and has them play
each other with real mouse input: on a clean connection, with 110 ms of added
lag each way, and through a dropped connection and a page reload. It then
checks the invite link a host on `localhost` hands out, and the GitHub Pages
copy: practice only, connected to a match server on another address, and
waiting for a sleeping server. Needs [Playwright](https://playwright.dev) with
Chromium available to Node.

```bash
npm run test:soak
```

A stress test: 300 simulated players (set `SOAK_PAIRS` and `SOAK_SECONDS` to
change it) play quick matches against the real server for 20 seconds while
some of them drop and reconnect, come back too late, open a second
connection, walk out, or send junk. It fails if any player sees something
inconsistent, the server logs an error, games stop finishing, rooms are left
behind, or memory grows.

## Layout

```
server/   HTTP static files, WebSocket lobby and match state
shared/   physics, shot solving, rules: used by both browser and tests
public/   the page: three.js scene, rally loop, menus, sound
scripts/  builds the copy for plain file hosts such as GitHub Pages
test/     unit, protocol, browser and stress tests
```

No build step when the Node server hosts the page. The only dependencies are [`ws`](https://github.com/websockets/ws)
on the server and [`three`](https://threejs.org) for rendering, which the
server hands to the browser straight from `node_modules`.

The pixel fonts in `public/fonts/` are Press Start 2P and VT323, both under the
SIL Open Font License; the licence texts are next to them.
