# Table Tennis Online — Spec

An original, browser-based 3D table tennis game for two players over the
internet. You move a paddle with the mouse or a finger, the view is from behind
your end of the table, and a game is first to 11.

It is a table tennis game in the casual "paddle follows your pointer" genre. All
code, art, sound and naming are original to this project.

## 1. Goals

- Two people on different devices can play a full game against each other with
  a link or a room code, no account needed.
- Hitting the ball feels immediate even with real-world latency.
- Works with mouse and touch, in landscape and portrait.
- One small Node process serves the page and runs the matches. No build step.

Non-goals: accounts, rankings, spectators, spin physics, doubles.

## 2. Game design

### 2.1 View and controls

- Each player always sees themselves at the near end of the table; the
  opponent's world is mirrored.
- The paddle sits on a vertical plane just behind your end of the table and
  follows the pointer (mouse hover, or drag with a finger; on touch it sits
  slightly above the finger so it stays visible), read at an even pace as
  described under "Smoothness" in section 6.
- **Hit**: automatic when the ball reaches your paddle after bouncing on your
  side. What the swing does:
  - sideways paddle speed aims the shot left/right,
  - upward (forward) paddle speed adds power: faster, flatter, deeper,
  - a still paddle gives a safe medium "block", a downward pull a short drop.
  - Contact point matters. The middle of the paddle is clean. The outer ring
    is a mishit: off the top edge flies long, off the bottom edge drops into
    the net, off a side edge sprays wide.
  - Contact is judged at the closest the paddle gets to the ball while the
    ball is in the hit zone, not at first touch, so a well-timed swing
    through the ball is clean.
  - A clean hit never lands wide and always arrives within the opponent's
    reach; moving sideways to get to a ball must not throw it off the table.
    Swing far too hard, though, and it lands long.
- **Serve**: the ball hovers at your end and follows your paddle sideways.
  Click, tap or press Space. The serve bounces once on your side, then on the
  opponent's side. If you wait 10 s it is served for you.

### 2.2 Rules

- First to 11, win by 2. One game per match, then "Rematch".
- Serve changes every 2 points, and every point from 10–10.
- The player who served first swaps on a rematch.
- A rally shot must cross the net and bounce once on the opponent's side.
- You lose the point if your shot touches the net, lands off the table, or
  bounces on your own side (serves excepted); or if the ball bounces twice on
  your side or gets past you after a legal bounce.
- Simplifications: any net touch is a fault (no lets), and a ball that has not
  bounced yet cannot be volleyed — if it reaches your end without bouncing it
  is out.

### 2.3 Modes

- **Quick match** — paired with the next player who asks.
- **Play a friend** — creates a room with a 4-letter code and a shareable
  link (`/?room=CODE`).
- **Practice** — offline against a computer opponent (easy / medium / hard).

Invite links are written to work on the other device: when the host has the
page open on `localhost`, the page asks its own server (`GET /lan`, answered
only to the local machine) for the computer's network address and builds the
link from that. On a phone the copy button opens the share sheet instead.

### 2.4 Around the rally

- **Rally counter** — from the fourth hit of a point a small "Rally N" chip
  shows under the scoreboard.
- **Result screen** — the score, the longest rally of the match and how long
  it took.
- **Reactions** (online only) — four fixed phrases: "Nice shot!", "Oops!",
  "Wow!", "Good game". Sent from the speech-bubble button, the keys 1–4, or
  the result screen. They appear as a bubble at the sender's end of the table.
  Fixed phrases only, so there is nothing to moderate.

## 3. Physics (shared by client and server-side tooling)

Units are metres and seconds. Origin is the centre of the table surface;
`x` across, `y` up, `z` along the table. The local player is at `+z`.

- Table 2.74 × 1.525, net 0.1525 high, ball radius 0.024.
- Ballistic flight with reduced gravity (5 m/s²) so rallies are readable; no
  drag, no spin. Fixed 240 Hz steps, exact parabola integration.
- Bounce on table: restitution 0.9, slight horizontal loss. Net stops the ball.
- Shots are *solved*, not reflected: the swing picks a landing point and a
  flight time, and the launch velocity is computed in closed form, lifted just
  enough to clear the net when the shot is meant to.
- The serve is solved in closed form as two arcs (own side, then over the net).
- One `Judge` state machine decides how each shot ends: `net`, `out`, `own`,
  `serve` (hitter's fault) or `miss`, `double` (receiver's fault). The same
  code judges live balls, predicts shots for the computer opponent, and
  estimates flight time for lag compensation.

## 4. Netcode

Transport: one WebSocket per player to the game server, JSON messages. The
server pairs players, relays, keeps the score and enforces turn order.

Authority is split so nobody ever waits on the network to hit a ball:

- **The hitter owns the hit.** Your client detects contact, computes the new
  trajectory and shows it at once, then sends it.
- **The receiver owns the outcome.** The client the ball is flying towards
  simulates it in its own real time and reports how the shot ended.
- **The server owns the match.** It checks that hits and results come from
  the right player for the current shot number, awards points, rotates the
  serve, and tells both clients.

Lag compensation: an incoming ball always starts from the opponent's contact
point at full speed, so the receiver gets the whole flight time to react. The
cost is hidden on the outgoing leg: after you hit, your copy of the ball runs
slightly slow (by `flight / (flight + myRTT + opponentRTT)`) so it arrives at
the opponent's paddle about when their reply reaches you. A short blend hides
any remaining gap.

Safety nets: a rally with no reply for 7 s goes to the last hitter; a serve
not taken within 20 s goes to the receiver.

### Dropped connections

Leaving on purpose (the Leave button) ends the match for both at once. A
connection that just drops mid-game does not:

- The server keeps the seat for 15 s, puts the match on hold, and tells the
  other player, who sees a countdown.
- Each seat has a secret token, sent with `start`. The client reconnects by
  itself and sends `resume` with the room code and token; so does a page that
  was reloaded (the seat is kept in `sessionStorage` for that tab).
- When both players are present again the interrupted point is replayed: same
  server, same score. Nothing that arrives while the match is on hold counts.
- A `resume` on a seat whose old socket still looks alive takes the seat over
  and closes the old socket; clients often notice a dead link before the
  server does.
- If the seat is not reclaimed in time the other player is told the opponent
  left. A seat gets four reconnects per game; a fifth drop forfeits, so a
  point cannot be dodged for ever by pulling the plug.
- Once the game is over there is nothing to hold: a drop simply closes the room.

The server can add artificial delay to every message (`LAG_MS`) so the
compensation can be tested and felt. Measured in the browser test with 110 ms
each way (240 ms ping for both players): the ball a player was watching was
on average 4 cm, at worst 11 cm, from where the opponent actually struck it
when the reply arrived. Uncompensated it would be about 1.5 m past the paddle.

### Messages

| Direction | Type | Fields | Meaning |
|---|---|---|---|
| C→S | `quick` / `create` / `join` | `name`, `code` | enter matchmaking |
| C→S | `cancel` / `leave` | | leave queue, room or match |
| C→S | `resume` | `code`, `token` | take back my seat after a drop or reload |
| C→S | `emote` | `id` | send reaction number `id` (rate limited) |
| C→S | `pad` | `x`, `y` | paddle position (≤30 Hz), relayed |
| C→S | `hit` | `seq`, `p`, `v`, `serve` | I struck the ball |
| C→S | `res` | `seq`, `o` | the shot `seq` aimed at me ended with outcome `o` |
| C→S | `rematch` | | play again |
| C→S | `ping` | `c`, `rtt` | latency probe |
| S→C | `room` / `queued` / `err` | `code`, `msg` | lobby state |
| S→C | `start` | `you`, `names`, `points`, `server`, `score`, `code`, `token` | match begins; `token` is the key to this seat |
| S→C | `resumed` | same as `start` | you are back in your seat |
| S→C | `away` / `back` | `grace` | opponent dropped (ms their seat is held) / returned |
| S→C | `emote` | `id` | opponent's reaction |
| S→C | `serve` | `server`, `seq` | the server may serve shot `seq` |
| S→C | `hit` / `pad` | as above | opponent's hit / paddle |
| S→C | `point` | `winner`, `o`, `score`, `over` | point awarded |
| S→C | `rematch` / `left` | | opponent wants a rematch / left |
| S→C | `pong` | `c`, `peer` | probe echo and the opponent's RTT |

Positions and velocities are sent in the sender's own frame; the receiver
mirrors `x` and `z`.

### Where the match server is

The page reads `<meta name="tt-server">`:

| Value | Meaning |
|---|---|
| empty | The server that served the page (the default) |
| a URL | A match server on another address; the WebSocket goes to `<URL>/ws` |
| `none` | No match server: the menu offers the computer opponent only |

`scripts/build-static.js` writes a copy of the page for plain file hosts
(GitHub Pages) with that value filled in from `GAME_SERVER_URL`. All paths in
the page are relative, so the copy works from a sub-folder.

A remote server on a free host may be asleep. The page pings its `/healthz`
when it opens and, on **Quick match**, **Play a friend** or an invite link,
keeps trying to connect for up to 75 seconds with a "Waking the game server"
note before it reports failure. The computer opponent stays available during
the wait, and choosing it ends the wait.

## 5. Structure

```
server/index.js     HTTP static files + WebSocket endpoint
server/lobby.js     rooms, quick-match queue, match state machine
shared/constants.js dimensions and tuning
shared/physics.js   ball step, shot and serve solvers, Judge, prediction
shared/rules.js     scoring and serve rotation
public/index.html   page and overlays
public/css/style.css
public/js/main.js   screens and flow
public/js/game.js   rally loop, hit detection, lag compensation
public/js/scene.js  three.js scene, camera fitting, effects
public/js/input.js  pointer → paddle
public/js/net.js    WebSocket link, reconnect
public/js/local.js  practice link: rules + computer opponent
public/js/audio.js  synthesised sounds
public/fonts/       pixel fonts and their licences
scripts/build-static.js  copy of the page for plain file hosts
test/               unit, protocol, browser and stress tests
Dockerfile          container image for hosting
render.yaml         blueprint for hosting the server on Render
.github/workflows/  tests on every push; GitHub Pages publishing
```

Dependencies: `ws` (server), `three` (rendering, served from `node_modules`).

## 6. Look and sound

An original retro arcade look: a 3D hall drawn at low resolution like an old
console game.

- **Picture.** The scene is drawn at a low internal resolution (about 330
  pixels on the short side of the screen) and scaled up with hard pixel
  edges. A last pass adds a 4×4 ordered dither with a limited number of
  colour levels, a vignette and faint scanlines. "Screen: sharp" on the menu
  draws at full resolution instead; the choice is remembered (`tt.screen` in
  local storage).
- **Hall.** A sports hall: red court floor, barriers with the game's name in
  pixel letters, stands with a two-frame pixel crowd that cheers faster after
  long rallies and when a game is won, walls, a banner, windows and roof
  lamps. One spotlight casts hard shadows; sky and fill lights soften the rest.
- **Table and kit.** A blue table on legs with white lines, a net with posts,
  and a flip scoreboard beside the table. Paddles are red on one face and
  black on the other. The ball is white with a dark outline so it reads at low
  resolution, with a blob shadow and a short trail; bounces leave a mark and
  hard hits throw sparks.
- **Players.** Low-poly figures whose arms reach the paddle with two-bone IK;
  they step and crouch toward wide or low balls and turn their heads to follow
  the ball. The opponent is always shown. Your own figure appears only in the
  menu fly-around, so it never hides the ball.
- **Camera.** A fixed play view that drifts slightly with the rally and
  shakes briefly on hard hits; the menu slowly circles the hall.
- **Type.** Press Start 2P and VT323 pixel fonts, bundled with the page under
  the SIL Open Font License (`public/fonts/`). Panels and buttons are drawn
  as pixel windows.
- **Sound.** Synthesised with WebAudio in the manner of an old sound chip:
  paddle, table, floor and net knocks, square-wave jingles for points and
  games, and a blip on menu buttons. Can be muted.

### Smoothness

- **Pointer.** Pointer events do not arrive in step with frames (a 125 Hz
  mouse gives a 60 Hz frame two updates one time and three the next), so the
  newest pointer position moves the paddle unevenly. The paddle is placed
  where the pointer was 7 ms before the frame, interpolated between the
  pointer reports around that time, including the browser's coalesced
  reports. When reports run late the last movement is carried on for at most
  8 ms; from 12 ms late that guess is taken back gradually, and by 20 ms the
  pointer counts as stopped and the paddle rests where it stopped.
- **Ball.** Physics runs in fixed 1/240 s steps. The ball is drawn between
  the last two steps, according to how far the frame is into the next step,
  rather than at the last step.
- **Opponent.** The opponent's paddle follows the positions it receives with
  a critically damped spring, and jumps to the contact point when their hit
  arrives, so a hit is never drawn away from the ball.
- **Paddles** lean with sideways speed and tilt with vertical speed.

## 7. Acceptance

All of the following pass (`npm test`, `npm run test:browser`,
`npm run test:soak`).

- Unit tests: solved shots land where aimed and clear the net; serves bounce
  on both sides; the Judge classifies each outcome; scoring and serve rotation
  follow the rules.
- Protocol test: two socket clients complete a game through the real server,
  including turn enforcement, timeouts, rematch, leaving, and every reconnect
  case (drop and resume, takeover, both players away, grace expiry, bad token,
  too many drops), reactions, and a full server.
- Browser test: two pages join one room through the invite link and play a
  game against each other with real pointer input; both scoreboards agree,
  rematch and leaving work, and lag compensation holds under added delay. A
  third run drops one player's connection and then reloads their page
  mid-match; both times they land back in the same game with the same score.
- Browser test, hosting: a host on `localhost` hands out an invite link with
  the machine's network address and a guest gets in through it; the static
  copy plays the computer without a server, plays online against a match
  server on another origin, and waits for a server that is still starting.
  The screen button switches between the retro and sharp picture and the
  choice survives a reload.
- Static copy test: complete, relative paths only, server setting filled in,
  and the build never wipes a directory it did not create.
- Stress test: 300 simulated players (also run with 1,000) play quick matches
  for 20 s while about 4% of them every 100 ms drop and reconnect, return too
  late, take over their own seat, walk out or send junk. No inconsistent
  state seen by any player, no server errors, no rooms or queue entries left
  behind, no memory growth.
- Visual check at phone portrait, small landscape, tablet, desktop and
  ultrawide sizes; touch input checked on an emulated phone.
