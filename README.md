# Table Tennis Online

A 3D table tennis game for two players in the browser. Send a friend a link,
move your paddle with the mouse or a finger, first to 11 wins. There is also a
practice mode against the computer.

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

Open <http://localhost:3000>. To try online play on one machine, open the page
in two windows: choose **Play a friend** in one and open the invite link in the
other.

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

## Playing over the internet

The game is one Node process that serves the page and runs matches over a
WebSocket on the same port, so it needs a host that runs Node and allows
WebSockets (a static-file host is not enough).

- Install command: `npm install`
- Start command: `npm start`
- The server reads the port from `PORT` and answers `GET /healthz` with `ok`
  for health checks.
- Put it behind HTTPS and the client switches to `wss://` by itself.
- On `SIGTERM` it closes its connections and exits, so deploys and restarts
  are clean.

Or as a container, with the `Dockerfile` in this repository:

```bash
docker build -t table-tennis-online .
```

```bash
docker run --rm -p 3000:3000 table-tennis-online
```

All match state is held in memory in that one process, so run a single
instance; restarting it ends the games in progress.

## Tests

```bash
npm test
```

Runs the unit tests (physics, shot solving, scoring) and the protocol tests
(socket clients playing through the real server, including every reconnect
case). GitHub Actions runs the same command on every push.

```bash
npm run test:browser
```

Opens two headless Chromium pages, joins them to one room and has them play
each other with real mouse input: on a clean connection, with 110 ms of added
lag each way, and through a dropped connection and a page reload. Needs
[Playwright](https://playwright.dev) with Chromium available to Node.

## Layout

```
server/   HTTP static files, WebSocket lobby and match state
shared/   physics, shot solving, rules: used by both browser and tests
public/   the page: three.js scene, rally loop, menus, sound
test/     unit, protocol and browser tests
```

No build step. The only dependencies are [`ws`](https://github.com/websockets/ws)
on the server and [`three`](https://threejs.org) for rendering, which the
server hands to the browser straight from `node_modules`.
