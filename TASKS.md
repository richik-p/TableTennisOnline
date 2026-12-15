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

### Milestone 3: getting it in front of two people

- [x] 23. Invite links that work on another device on the same network
- [x] 24. Page can use a match server on another address, or none (practice only)
- [x] 25. Static copy of the page for GitHub Pages, with a workflow that publishes it
- [x] 26. Wait for a sleeping match server instead of failing
- [x] 27. Stress test: hundreds of simulated players with dropped connections and junk
- [x] 28. Browser test covers the network invite link and the static copy
- [x] 29. Hosting guide: one host for everything, or GitHub Pages plus a match server

### Milestone 4: live

- [x] 30. `main` is the default branch (done by the owner in the repository settings)
- [x] 31. One-step server deploy: Render link and blueprint checked against Render's own examples
- [x] 32. GitHub Pages switched on (Settings → Pages → Source: GitHub Actions) and the page published
- [ ] 33. Match server running on a host
- [ ] 34. `GAME_SERVER_URL` set, so the published page offers online play
- [ ] 35. Two people play a game on the live address

### Milestone 5: retro look, smoother feel

- [x] 36. Retro picture: low-resolution render with dither, vignette and scanlines, and a sharp option
- [x] 37. Sports hall: court floor, barriers, stands with a pixel crowd, lamps, hard shadows
- [x] 38. Table, net, scoreboard, paddles and ball redone to look like the real thing
- [x] 39. Player figures: IK arms, footwork, crouching, head following the ball
- [x] 40. Pixel fonts; menus and HUD drawn as pixel windows
- [x] 41. Sound-chip sounds and jingles
- [x] 42. Paddle follows the pointer at an even pace
- [x] 43. Ball drawn between physics steps; opponent paddle on a spring
- [x] 44. Tests for the screen setting; practice test step made immune to long rallies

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

- **23 Network invite links** — started on `0.0.0.0`, the server prints the address other devices can use. A page opened on `localhost` asks `GET /lan` (answered only to the local machine) for that address and writes the invite link with it, with a note that it works on the same network. On phones the copy button opens the share sheet.
- **24 Server setting** — `<meta name="tt-server">` in `public/index.html`: empty means the server that served the page, a URL means a match server elsewhere, `none` hides online play and leaves the computer opponent. `/healthz` is readable from other origins so a page hosted elsewhere can wake the server.
- **25 Static copy** — `scripts/build-static.js` (`npm run build:static`) writes the page, `shared/` and the two three.js files to `dist/` with the server setting filled in from `GAME_SERVER_URL`; it refuses to wipe a directory it did not create. `.github/workflows/pages.yml` tests, builds and publishes it to GitHub Pages on every push to `main`, and only posts a notice when Pages is not switched on yet.
- **26 Sleeping server** — with a remote match server the page pings it on load and, when asked to go online, retries for up to 75 s behind a "Waking the game server" note. The online buttons are held meanwhile; the computer opponent stays available and choosing it stops the waiting.
- **27 Stress test** — `test/soak.js` (`npm run test:soak`). 300 players for 20 s: 7,505 games started, 5,792 finished, about 19,000 messages a second, 878 dropped connections, 208 takeovers, 312 walkouts, 895 junk bursts; nothing inconsistent, 0 rooms left, heap 7.4 → 10.3 MB. 1,000 players for 45 s: 43,201 games started, about 48,600 messages a second, same clean result.
- **28 Browser test** — two more runs. Network: the host on `localhost` gets a link with the machine's address and a guest joins through it. Static copy, served from sub-folders of another origin: practice-only plays the computer and ignores invite links, the online copy seats two players through a match server on a different address, and the third copy waits for a server that starts late.
- **29 Hosting guide** — README sections "Play with someone" and "Put it online"; `render.yaml` blueprint for the server.

- **30 Default branch** — switched to `main` by the owner; this had to be done in the GitHub settings.
- **31 Server deploy** — README has a Render deploy link for this repository. `render.yaml` uses the same fields as Render's current Node examples. The Pages workflow now tells "Pages is off" (a notice, nothing published) apart from "could not read the setting" (a warning, and it tries to publish). A manual run of the workflow on `main` built the copy and skipped publishing, as intended while Pages is off.
- **32 Published** — the owner switched Pages on; the Pages workflow then built and deployed commit `427820d`, and GitHub reports the deployment live at <https://richik-p.github.io/TableTennisOnline/>. It is the practice-only copy (computer opponent) until a match server address is set. The development session cannot open that address, so the live page itself was not looked at from here: what was checked is GitHub's deployment status, that the uploaded copy is the size of a local build of the same commit, and that the same build passes the static-copy and browser tests when served from a sub-folder.

- **36 Retro picture** — `public/js/scene.js` draws the scene into a low-resolution target (about 330 pixels on the short side) and scales it up with hard edges through a pass that converts to sRGB, darkens the corners, applies a 4×4 ordered dither with 31 levels per channel and adds a scanline per pixel row. "Screen: sharp" on the menu turns it off; the choice is kept in `localStorage`.
- **37 Hall** — red court floor, barriers with pixel-lettered signs, stands with a two-frame crowd texture that animates faster after long rallies and game points, walls, banner, windows and roof lamps; one spotlight with hard shadows plus hemisphere and fill lights, and fog. Signs and the scoreboard are redrawn once the pixel font has loaded.
- **38 Table and kit** — blue table on legs, net with posts, a 3D flip scoreboard, red/black paddles, a white ball with a dark outline (so it stays readable at low resolution), blob shadow, bounce marks, sparks on hard hits, a short camera shake.
- **39 Players** — low-poly figures; two-bone IK puts the hand on the paddle, a spring moves the body sideways, the figure steps and crouches toward wide or low balls, the head turns to the ball and the feet shuffle. The opponent is always shown; your own figure only in the menu fly-around.
- **40 Fonts and screens** — Press Start 2P and VT323 (`@fontsource` 5.3.1 Latin files) in `public/fonts/` with their OFL licences; `server/index.js` serves `.woff2` and `.txt` with the right types. `style.css` rewritten as pixel windows, press-down buttons, a dithered backdrop behind overlays; every ID and class kept.
- **41 Sounds** — `public/js/audio.js`: chip-style paddle, table, floor and net knocks, square-wave jingles for point and game won or lost, a blip on menu buttons.
- **42 Even paddle** — `public/js/input.js` keeps 120 ms of pointer reports (coalesced ones included) and the paddle is placed where the pointer was 7 ms before the frame. Measured with a synthetic 125 Hz pointer moving at constant speed: the frame-to-frame change in paddle speed went from 6–47% (newest pointer position, varies by run) to 0.2–4%. Late reports are extrapolated for at most 8 ms, taken back gradually from 12 ms late, so a pointer that stops leaves the paddle where it stopped.
- **43 Even ball and opponent** — the ball is drawn between the last two 240 Hz physics steps; over a practice rally the frame-to-frame change in the ball's drawn speed went from 4.0% to 0.1%. The opponent's paddle follows on a critically damped spring and jumps to the contact point on their hit. Paddles lean and tilt with their speed.
- **44 Tests** — the browser test now switches the screen setting, reloads, and checks it was kept. The practice-only step had once timed out when the test player and the easy bot rallied past the 60 s limit; the test player now lets every fourth ball go. All suites pass: unit and protocol (42), browser, soak (300 players, 7,574 games started, 0 rooms left, heap 7.3 → 10.4 MB). Software rendering here: 1280×720 about 19 fps (23 before this milestone; 16 with the sharp setting), 640×360 61 fps, a 390×844 phone 47–55 fps.

## Notes

- The GitHub repository uses SHA-256 object IDs; the local clone had been created as SHA-1 and could not push, so it was rebuilt as SHA-256 with the same commits.
- Building the image here needed the base image from a mirror and the sandbox proxy's certificate passed in, because Docker Hub rate-limits this network; the committed `Dockerfile` is the plain version.
- The browser in this sandbox may not open WebSockets to anything but localhost, so in the network run here the guest joined through the network address as a plain socket rather than as a second browser page; the test uses a browser guest wherever the browser allows it.
- Not tried yet: the Pages workflow publishing for real (Pages has to be switched on in the repository settings first) and `render.yaml` on a Render account.
- Repository settings (default branch, Pages, variables) and branch deletion cannot be changed from the development session; the owner does those on GitHub.
- Headless Chromium here renders in software (about 19 fps at 1280×720 with the retro hall), so the browser test uses a 640×360 window to hold 60 fps. A real graphics card is far faster; the low internal resolution also keeps the retro picture cheap on phones.
