# Tasks

Checked off as each one is finished. See [SPEC.md](SPEC.md) for the design.

- [x] 1. Write the spec (`SPEC.md`) and this task list
- [x] 2. Project scaffold: `package.json`, dependencies, `.gitignore`
- [x] 3. Shared physics: ball step, shot solver, serve solver, Judge, prediction
- [x] 4. Shared rules: scoring and serve rotation
- [x] 5. Unit tests for physics and rules
- [x] 6. Game server: static files, WebSocket lobby, match state machine
- [x] 7. Protocol tests: two socket clients through a full game
- [x] 8. 3D scene: table, net, paddles, ball, shadows, camera fitting
- [x] 9. Input and rally loop: pointer paddle, hit detection, serve, judging
- [x] 10. Practice mode with a computer opponent
- [x] 11. Online link: matchmaking, relay, lag compensation
- [x] 12. Screens and HUD: menu, waiting room, scoreboard, results, rematch
- [x] 13. Sound effects
- [x] 14. Browser test: two pages play each other; landscape and portrait check
- [x] 15. README: how to run, play and deploy

### Milestone 2: playing it for real

- [x] 16. Reconnect: hold a dropped player's seat and resume the match
- [x] 17. Protocol tests for every reconnect case
- [x] 18. Rally counter and match statistics on the result screen
- [x] 19. Quick reactions between online players
- [x] 20. Hosting kit: Dockerfile, clean shutdown, connection cap
- [x] 21. Browser test covers a dropped connection, a page reload and reactions
- [x] 22. CI: run the tests on every push

## Log

- **1 Spec** — `SPEC.md` covers game design, physics, netcode, message table, file layout and acceptance checks.
- **2 Scaffold** — ES-module Node project; `ws` 8 and `three` 0.187 installed; no build step.
- **3 Physics** — `shared/physics.js`: exact-parabola ball step with net/table/floor collisions, closed-form rally and serve solvers, `Judge`, `predictShot`. Tuned so a still paddle returns in about 1.1 s and a full swing in about 0.6 s.
- **4 Rules** — `shared/rules.js`: first to 11 by 2, serve every 2 points then every point from 10–10.
- **5 Unit tests** — 19 tests. Two design changes came out of them: clean hits are now clamped so the ball never lands wide just because the paddle was moving sideways to reach it, and the angle is limited so a clean shot always arrives within the receiver's reach.
- **6 Server** — `server/index.js` serves `public/`, `shared/` and the two three.js files (gzip, ETag, path-traversal safe, `/healthz`) and hosts the WebSocket at `/ws` with a flood guard and heartbeat. `server/lobby.js` holds rooms, the quick-match queue and the per-match state machine (shot numbers, turn order, timeouts, rematch).
- **7 Protocol tests** — 10 tests with real sockets against the real server: lobby errors, quick match, a full game with out-of-turn and malformed messages rejected, both timeouts, rematch, disconnect, ping, garbage input.
- **8 Scene** — `public/js/scene.js`: table, net, paddles, glowing ball with drop shadow and trail, floor light pool; camera auto-fits landscape and portrait. Effects are pooled and shaders precompiled so nothing stutters mid-rally. Own paddle fades as the ball approaches so it never hides the ball.
- **9 Rally loop** — `public/js/game.js` + `input.js`: pointer-to-plane paddle, swing velocity over a 70 ms window, serve, live judging of incoming shots. Found and fixed in testing: contact is now scored at the closest approach of paddle and ball rather than at first touch, otherwise every upward swing counted as an edge mishit.
- **10 Practice** — `public/js/local.js`: the same link interface as online, with a bot whose paddle has a top speed, a reaction delay and a reading error (three levels).
- **11 Online** — `public/js/net.js`: lobby calls, relay, ping. Outgoing balls are slowed by the measured round trip so the opponent's reply lines up.
- **12 Screens** — menu, waiting room with code and invite link (`/?room=CODE` auto-joins), scoreboard with serve marker and ping, point banners, result screen with rematch, two-press leave.
- **13 Sound** — `public/js/audio.js`: WebAudio-synthesised paddle, table, net and point sounds, with a mute toggle that is remembered.
- **14 Browser test** — `test/browser.e2e.js`: two headless pages, invite-link join, a full game with real mouse input, rematch, leave. A second run adds 110 ms of lag each way and measures lag compensation: the watched ball was 4 cm off on average (11 cm worst) when the opponent's reply arrived. Layout checked at five screen sizes and touch input on an emulated phone; that turned up and fixed a menu overflow on narrow phones.
- **15 README** — how to run, play, host and test.

- **16 Reconnect** — `server/lobby.js` gives each seat a token and, when a connection drops mid-game, holds the seat for 15 s with the match on hold; `resume` takes the seat back and the interrupted point is replayed. `public/js/net.js` reconnects by itself and keeps the seat in `sessionStorage`, so a page reload returns to the same match. Leave now says goodbye explicitly, so leaving still ends the match at once. Four reconnects per seat per game, then a drop forfeits.
- **17 Reconnect tests** — 9 new protocol tests: drop and resume (score kept, same server, next shot number), messages ignored while on hold, grace expiry, wrong room or token, takeover of a seat whose old socket is still open, both players away, the reconnect limit, and a drop after game over.
- **18 Rally counter and stats** — a "Rally N" chip from the fourth hit; the result screen shows the longest rally and the match time.
- **19 Reactions** — four fixed phrases sent from a HUD button, keys 1–4 or the result screen, relayed by the server with a rate limit and shown as a bubble at the sender's end. Checking them on a phone showed the HUD had no room left with long names, so narrow screens now use a tighter HUD with the ping as a signal dot.
- **20 Hosting kit** — `Dockerfile` and `.dockerignore`; the server exits cleanly on `SIGTERM`, clears its timers on close, and turns connections away past `MAX_CLIENTS`. The image was built and run here: page, a WebSocket match, the health check and `docker stop` (244 ms, exit 0) all worked.
- **21 Browser test** — third run in `test/browser.e2e.js`: reactions both ways, then one player's socket is cut (the other sees the countdown banner, the seat is taken back), then that player's page is reloaded mid-match (same score, same opponent), and the game is played out.
- **22 CI** — `.github/workflows/test.yml` runs `npm ci` and `npm test` (unit and protocol tests) on every push to `main` and on pull requests. The browser test is not part of it: it needs Playwright and is run by hand.

## Notes

- The GitHub repository uses SHA-256 object IDs; the local clone had been created as SHA-1 and could not push, so it was rebuilt as SHA-256 with the same commits.
- Building the image here needed the base image from a mirror and the sandbox proxy's certificate passed in, because Docker Hub rate-limits this network; the committed `Dockerfile` is the plain version.
- Headless Chromium here renders in software (about 23 fps at 1280×720), so the browser test uses a 640×360 window to hold 60 fps.
