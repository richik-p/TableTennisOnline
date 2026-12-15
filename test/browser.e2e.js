// End-to-end check in real browsers: two pages join one room and play each
// other with real mouse input: on a clean connection, with lag, and through
// a dropped connection and a page reload. Then the same from another device's
// point of view, and from the copy of the game built for plain file hosts.
//
//   npm run test:browser
//
// Needs Playwright with Chromium available to Node (`npm i -D playwright`,
// or a global install on NODE_PATH).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createGameServer, lanAddresses } from '../server/index.js';
import { buildStatic } from '../scripts/build-static.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const SHOTS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'shots');
const VIEW = { width: 640, height: 360 }; // small enough for software rendering at 60 fps
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs in the page: a probe the driver polls, and counters for the asserts.
async function installProbe() {
  // Relative to the page, so it also works for a copy served from a sub-folder.
  const P = await import(new URL('shared/physics.js', document.baseURI).href);
  const C = await import(new URL('shared/constants.js', document.baseURI).href);
  const g = window.__tt.game;
  const stats = { hitsSent: 0, hitsSeen: 0, snaps: [], oppMoved: 0, points: [] };
  window.__stats = stats;

  const launch = g.launch.bind(g);
  g.launch = (v, serve) => { stats.hitsSent += 1; launch(v, serve); };
  const onHit = g.onHit.bind(g);
  g.onHit = (m) => {
    stats.hitsSeen += 1;
    // How far the ball we were drawing is from where the opponent really hit it.
    if (g.live && g.owner === 'me') {
      stats.snaps.push(Math.hypot(g.shown.x + m.p[0], g.shown.y - m.p[1], g.shown.z + m.p[2]));
    }
    onHit(m);
  };
  const onPad = g.onPad.bind(g);
  g.onPad = (m) => { stats.oppMoved += 1; onPad(m); };
  const onPoint = g.onPoint.bind(g);
  g.onPoint = (m) => { stats.points.push(m.o); onPoint(m); };

  window.__probe = (svx, svy) => {
    const out = {
      mode: g.mode,
      canServe: g.mode === 'serve' && g.server === g.me,
      shot: g.shot,
      score: [g.score[g.me], g.score[1 - g.me]],
      target: null,
    };
    if (g.live && g.owner === 'opp' && g.mode === 'rally') {
      // Fly a copy of the ball to my paddle plane and aim the mouse there,
      // approaching along the swing direction over the last 160 ms.
      const c = { ...g.ball };
      const ev = [];
      let t = 0;
      while (c.z < C.PADDLE.PLANE_Z && t < 3) {
        ev.length = 0;
        P.stepBall(c, C.PHYS.DT, ev);
        t += C.PHYS.DT;
      }
      const lead = Math.min(t, 0.16);
      out.target = window.__tt.scene.worldToScreen(c.x - svx * lead, c.y - svy * lead, C.PADDLE.PLANE_Z);
    }
    return out;
  };
}

const gameOver = (st) => st.mode === 'over';

// Play one page with the mouse until `done` says so (by default, game over).
async function drive(page, { vx = 0, vy = 0, missEvery = 0 }, deadline, done = gameOver) {
  let lastShot = -1;
  let incoming = 0;
  let skip = false;
  let serveSince = 0;
  for (;;) {
    assert.ok(Date.now() < deadline, 'game did not finish in time');
    const st = await page.evaluate(([a, b]) => window.__probe(a, b), [vx, vy]);
    if (done(st)) return st;
    if (st.target) {
      if (st.shot !== lastShot) {
        lastShot = st.shot;
        incoming += 1;
        skip = missEvery > 0 && incoming % missEvery === 0;
      }
      const x = skip ? 4 : Math.min(VIEW.width - 2, Math.max(2, st.target.x));
      const y = skip ? 4 : Math.min(VIEW.height - 2, Math.max(2, st.target.y));
      await page.mouse.move(x, y);
    } else if (st.canServe) {
      serveSince ||= Date.now();
      if (Date.now() - serveSince > 500) {
        await page.mouse.down();
        await page.mouse.up();
        serveSince = 0;
      }
    }
    await sleep(8);
  }
}

// invite: how B gets its link. By default, the room code on the page B was told about.
async function openPair(browser, base, invite = async (code) => `${base}?room=${code}`) {
  const errors = [];
  const pages = [];
  const contexts = [];
  for (const who of ['A', 'B']) {
    const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
    contexts.push(context);
    const page = await context.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${who} console: ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`${who} page error: ${e.message}`));
    pages.push(page);
  }
  const [a, b] = pages;

  // A creates a room; B arrives through the invite link.
  await a.goto(base);
  await a.fill('#name', 'Ann');
  await a.click('#btn-create');
  await a.waitForSelector('#wait:not([hidden])');
  const code = (await a.textContent('#room-code')).trim();
  assert.match(code, /^[A-Z]{4}$/);
  await b.addInitScript(() => localStorage.setItem('tt.name', 'Bob'));
  await b.goto(await invite(code, a));
  for (const page of pages) {
    await page.waitForSelector('body[data-screen="game"]');
    await page.evaluate(installProbe);
    await page.mouse.move(VIEW.width / 2, VIEW.height * 0.7);
  }
  assert.equal(await a.textContent('#name-opp'), 'Bob');
  assert.equal(await b.textContent('#name-opp'), 'Ann');
  assert.equal(new URL(b.url()).search, '', 'invite code is cleared from the address bar');
  return { a, b, code, errors, close: () => Promise.all(contexts.map((c) => c.close())) };
}

const onePoint = (st) => st.score[0] + st.score[1] >= 1;

// Both pages play until the first point has been scored.
async function playPoint(a, b) {
  const deadline = Date.now() + 60000;
  const [st] = await Promise.all([
    drive(a, { vx: 0.6, vy: 1.4 }, deadline, onePoint),
    drive(b, { vx: -0.5, vy: 1.0, missEvery: 2 }, deadline, onePoint),
  ]);
  return st;
}

async function playGame(a, b, deadlineMs, options = {}) {
  const deadline = Date.now() + deadlineMs;
  const [sa, sb] = await Promise.all([
    drive(a, { vx: 0.6, vy: 1.4, ...options.a }, deadline),
    drive(b, { vx: -0.5, vy: 1.0, missEvery: 3, ...options.b }, deadline),
  ]);
  // Both players saw the same game from opposite ends.
  assert.deepEqual(sa.score, sb.score.slice().reverse());
  assert.ok(Math.max(...sa.score) >= 3 && Math.abs(sa.score[0] - sa.score[1]) >= 2, `final score ${sa.score}`);
  return sa.score;
}

async function cleanRun(browser, shots) {
  const game = createGameServer({ points: 3, timing: { START_DELAY: 900, POINT_PAUSE: 700 } });
  const port = await game.listen(0, '127.0.0.1');
  let pair;
  try {
    pair = await openPair(browser, `http://127.0.0.1:${port}/`);
    const { a, b, errors } = pair;
    const score = await playGame(a, b, 150000);
    console.log(`  clean connection: game finished ${score.join('-')} (Ann-Bob)`);

    const stats = await Promise.all([a, b].map((p) => p.evaluate(() => window.__stats)));
    // Every hit one player sent, the other received.
    assert.equal(stats[0].hitsSent, stats[1].hitsSeen);
    assert.equal(stats[1].hitsSent, stats[0].hitsSeen);
    assert.ok(stats[0].hitsSent + stats[1].hitsSent >= 6, 'there were real rallies');
    // How many depends on how long the rallies ran; a short 3-0 game gives about twenty.
    assert.ok(stats[0].oppMoved >= 8 && stats[1].oppMoved >= 8, `paddle positions were relayed (${stats[0].oppMoved}, ${stats[1].oppMoved})`);
    assert.deepEqual(stats[0].points, stats[1].points);
    console.log(`  hits: Ann ${stats[0].hitsSent}, Bob ${stats[1].hitsSent}; points ended by: ${stats[0].points.join(', ')}`);

    // Result screens agree with each other.
    for (const page of [a, b]) await page.waitForSelector('#over:not([hidden])');
    const titles = [await a.textContent('#over-title'), await b.textContent('#over-title')];
    assert.equal(titles.filter((t) => t === 'You win!').length, 1, `titles: ${titles}`);
    if (shots) await a.screenshot({ path: path.join(SHOTS, 'over.png') });

    // Rematch needs both; then a fresh game starts.
    await a.click('#btn-rematch');
    await b.waitForFunction(() => /rematch/.test(document.getElementById('over-note').textContent));
    await b.click('#btn-rematch');
    for (const page of [a, b]) {
      await page.waitForSelector('body[data-screen="game"]');
      assert.equal(await page.textContent('#pts-me'), '0');
      assert.equal(await page.textContent('#pts-opp'), '0');
    }

    // Leaving sends the other player back to the menu with a notice.
    await a.click('#btn-leave');
    await a.click('#btn-leave');
    await a.waitForSelector('body[data-screen="menu"]');
    await b.waitForSelector('body[data-screen="menu"]');
    assert.match(await b.textContent('#toast'), /Ann left/);
    assert.equal(game.lobby.rooms.size, 0);
    assert.deepEqual(errors, []);
  } finally {
    await pair?.close();
    await game.close();
  }
}

async function laggyRun(browser, shots) {
  const lag = 110; // each way, so 220 ms ping for both players
  const game = createGameServer({ points: 3, lag, timing: { POINT_PAUSE: 900 } });
  const port = await game.listen(0, '127.0.0.1');
  let pair;
  try {
    pair = await openPair(browser, `http://127.0.0.1:${port}/`);
    const { a, b, errors } = pair;
    if (shots) {
      await sleep(3200);
      await a.screenshot({ path: path.join(SHOTS, 'serve.png') });
    }
    const score = await playGame(a, b, 200000, { a: { vx: 0.4, vy: 0.6 }, b: { vx: -0.4, vy: 0.6, missEvery: 4 } });
    const stats = await Promise.all([a, b].map((p) => p.evaluate(() => window.__stats)));
    const ping = await a.textContent('#ping');
    assert.ok(parseInt(ping, 10) >= 2 * lag - 20, `ping shown: ${ping}`);
    const snaps = [...stats[0].snaps, ...stats[1].snaps];
    assert.ok(snaps.length >= 4, 'not enough returned shots to measure');
    const mean = snaps.reduce((s, v) => s + v, 0) / snaps.length;
    console.log(
      `  ${lag} ms each way (ping ${ping}): game finished ${score.join('-')}; ` +
        `ball was off by ${mean.toFixed(2)} m on average, ${Math.max(...snaps).toFixed(2)} m at worst, ` +
        `when the opponent's ${snaps.length} returns arrived`,
    );
    // Without compensation the ball would be about (4 x lag) x speed, roughly 1.5 m, past the paddle.
    assert.ok(mean < 0.35, `lag compensation is off: mean snap ${mean.toFixed(2)} m`);
    assert.deepEqual(errors, []);
  } finally {
    await pair?.close();
    await game.close();
  }
}

// A match survives a dropped connection and a page reload; reactions arrive.
async function reconnectRun(browser, shots) {
  const game = createGameServer({ points: 3, timing: { START_DELAY: 900, POINT_PAUSE: 700, RESUME_DELAY: 700 } });
  const port = await game.listen(0, '127.0.0.1');
  let pair;
  try {
    pair = await openPair(browser, `http://127.0.0.1:${port}/`);
    const { a, b, errors } = pair;
    const room = [...game.lobby.rooms.values()][0];
    const shown = (id) => `document.getElementById('${id}').classList.contains('show')`;
    const banner = (page) => page.textContent('#banner .title');

    // Reactions: from the picker and from the keyboard.
    await a.click('#btn-react');
    await a.click('#reactions [data-emote="0"]');
    await b.waitForFunction(shown('say-opp'));
    assert.equal(await b.textContent('#say-opp'), 'Nice shot!');
    assert.equal(await a.textContent('#say-me'), 'Nice shot!');
    assert.ok(await a.isHidden('#reactions'), 'the picker closes after sending');
    await b.keyboard.press('2');
    await a.waitForFunction(() => /Oops/.test(document.getElementById('say-opp').textContent));
    if (shots) await a.screenshot({ path: path.join(SHOTS, 'reaction.png') });

    // Play the first point.
    const before = await playPoint(a, b);

    // Ann's connection drops. Bob is told and waits; Ann gets her seat back.
    await Promise.all([
      b.waitForFunction(() => /Ann lost connection/.test(document.querySelector('#banner .title').textContent)),
      a.evaluate(() => window.__tt.link.ws.close()),
    ]);
    await a.waitForFunction(() => /Back in play/.test(document.querySelector('#banner .title').textContent));
    await b.waitForFunction(() => /Back in play/.test(document.querySelector('#banner .title').textContent));
    assert.deepEqual(room.drops, [1, 0]);
    assert.equal(await banner(b), 'Back in play');
    console.log('  dropped connection: seat taken back, point replayed');

    // Ann reloads the page mid-match and lands back in the same game.
    await a.reload();
    await a.waitForSelector('body[data-screen="game"]');
    await a.evaluate(installProbe);
    await a.mouse.move(VIEW.width / 2, VIEW.height * 0.7);
    assert.equal(await a.textContent('#name-opp'), 'Bob');
    assert.deepEqual([await a.textContent('#pts-me'), await a.textContent('#pts-opp')], before.score.map(String));
    assert.deepEqual(room.drops, [2, 0]);
    assert.ok(game.lobby.rooms.has(room.code));
    console.log(`  page reload at ${before.score.join('-')}: back in the same match`);

    // The match then plays out normally.
    const score = await playGame(a, b, 150000);
    console.log(`  game finished ${score.join('-')} (Ann-Bob)`);
    for (const page of [a, b]) await page.waitForSelector('#over:not([hidden])');
    assert.match(await b.textContent('#over-stats'), /Longest rally \d+ shots · Match time \d+:\d\d/);
    assert.match(await a.textContent('#over-stats'), /Match time \d+:\d\d/);
    await b.click('#over-react [data-emote="3"]');
    await a.waitForFunction(() => /Good game/.test(document.getElementById('say-opp').textContent));
    if (shots) await a.screenshot({ path: path.join(SHOTS, 'over-stats.png') });

    // A finished game does not hold seats: closing the tab ends the room at once.
    await a.close();
    await b.waitForSelector('body[data-screen="menu"]');
    assert.match(await b.textContent('#toast'), /Ann left/);
    assert.equal(game.lobby.rooms.size, 0);
    assert.deepEqual(errors, []);
  } finally {
    await pair?.close();
    await game.close();
  }
}

// Can a page in this browser hold a WebSocket to that address? Some locked-down
// machines send everything that is not localhost through a proxy that refuses it.
async function browserReaches(browser, base) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto(base);
    return await page.evaluate(
      () =>
        new Promise((resolve) => {
          const ws = new WebSocket(new URL('ws', location.href.replace(/^http/, 'ws')));
          ws.onopen = () => { ws.close(); resolve(true); };
          ws.onerror = () => resolve(false);
          setTimeout(() => resolve(false), 4000);
        }),
    );
  } catch {
    return false;
  } finally {
    await context.close();
  }
}

// One player runs the server on their own computer and opens it as
// "localhost". The link they send must still work on another device.
async function networkRun(browser) {
  const game = createGameServer({ points: 3, timing: { START_DELAY: 900, POINT_PAUSE: 700 } });
  const port = await game.listen(0, '0.0.0.0');
  const local = `http://localhost:${port}/`;
  const [address] = await lanAddresses();
  let pair;
  let host;
  let guest;
  try {
    if (!address) {
      console.log('  this machine has no network address: nothing to check');
      return;
    }
    const link = new RegExp(`^http://${address.replaceAll('.', '\\.')}:${port}/\\?room=[A-Z]{4}$`);
    if (await browserReaches(browser, `http://${address}:${port}/`)) {
      let sent = '';
      pair = await openPair(browser, local, async (code, a) => (sent = (await a.textContent('#invite-url')).trim()));
      const { a, b, code, errors } = pair;
      assert.match(sent, link);
      assert.ok(sent.endsWith(code));
      assert.equal(new URL(b.url()).hostname, address, 'the guest is playing through the network address');
      const st = await playPoint(a, b);
      console.log(`  host on localhost, guest through ${address}: playing, ${st.score.join('-')} after the first point`);
      assert.deepEqual(errors, []);
      return;
    }

    // The browser here may not talk to the network address, so the guest is
    // a plain socket instead: it still has to get in through that address.
    host = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
    const a = await host.newPage();
    const errors = [];
    a.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    a.on('pageerror', (e) => errors.push(e.message));
    await a.goto(local);
    await a.fill('#name', 'Ann');
    await a.click('#btn-create');
    await a.waitForSelector('#wait:not([hidden])');
    const code = (await a.textContent('#room-code')).trim();
    const sent = (await a.textContent('#invite-url')).trim();
    assert.match(sent, link);
    assert.ok(sent.endsWith(code));
    assert.match(await a.textContent('#invite-note'), /same Wi-Fi or network/);
    const page = await fetch(sent);
    assert.equal(page.status, 200, 'the link opens the game from the network address');
    assert.match(await page.text(), /<meta name="tt-server"/);

    guest = new WebSocket(`ws://${address}:${port}/ws`);
    const started = new Promise((resolve, reject) => {
      guest.addEventListener('error', () => reject(new Error('no socket through the network address')));
      guest.addEventListener('message', (e) => {
        const msg = JSON.parse(e.data);
        if (msg.t === 'start') resolve(msg);
      });
    });
    await new Promise((resolve) => guest.addEventListener('open', resolve, { once: true }));
    guest.send(JSON.stringify({ t: 'join', code, name: 'Bob' }));
    const start = await started;
    assert.deepEqual(start.names, ['Ann', 'Bob']);
    await a.waitForSelector('body[data-screen="game"]');
    assert.equal(await a.textContent('#name-opp'), 'Bob');
    assert.deepEqual(errors, []);
    console.log(`  host on localhost, link through ${address}: page served, guest seated over a plain socket`);
    console.log('  (this browser may not open sockets to a network address, so no browser guest here)');
  } finally {
    guest?.close();
    await host?.close();
    await pair?.close();
    await game.close();
  }
}

function serveFolder(root) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  return http.createServer((req, res) => {
    let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.join(root, rel);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
}

const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

// The copy built for plain file hosts such as GitHub Pages, served from
// sub-folders of a different origin than the match server.
async function staticRun(browser) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-site-'));
  const game = createGameServer({ points: 3, timing: { START_DELAY: 900, POINT_PAUSE: 700 } });
  const gamePort = await game.listen(0, '127.0.0.1');
  const latePort = await freePort();
  buildStatic(path.join(root, 'solo'));
  buildStatic(path.join(root, 'online'), `http://127.0.0.1:${gamePort}`);
  buildStatic(path.join(root, 'asleep'), `http://127.0.0.1:${latePort}`);
  const site = serveFolder(root);
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${site.address().port}`;
  let pair;
  let late;
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
  try {
    // 1. No match server set: the computer opponent works, online play is not offered.
    const errors = [];
    const solo = await context.newPage();
    solo.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    solo.on('pageerror', (e) => errors.push(e.message));
    await solo.goto(`${base}/solo/?room=ABCD`);
    assert.ok(await solo.isHidden('#btn-quick'));
    assert.ok(await solo.isHidden('#btn-create'));
    assert.ok(await solo.isHidden('#join-form'));
    assert.equal(await solo.getAttribute('body', 'data-screen'), 'menu', 'an invite link does nothing here');
    // The screen button turns the retro filter off and on, and the page remembers it.
    const screenMode = () => solo.evaluate(() => [window.__tt.scene.retro, localStorage.getItem('tt.screen')].join());
    await solo.click('#btn-screen');
    assert.equal(await solo.textContent('#btn-screen'), 'Screen: sharp');
    assert.equal(await screenMode(), 'false,sharp');
    await solo.reload();
    assert.equal(await screenMode(), 'false,sharp');
    await solo.click('#btn-screen');
    assert.equal(await solo.textContent('#btn-screen'), 'Screen: retro');
    assert.equal(await screenMode(), 'true,retro');
    await solo.click('[data-level="easy"]');
    await solo.waitForSelector('body[data-screen="game"]');
    await solo.evaluate(installProbe);
    await solo.mouse.move(VIEW.width / 2, VIEW.height * 0.7);
    // Let every fourth ball go, so a long rally with the bot cannot outlast the deadline.
    const st = await drive(solo, { vx: 0.4, vy: 1.0, missEvery: 4 }, Date.now() + 60000, onePoint);
    assert.equal(await solo.textContent('#name-opp'), 'Rookie bot');
    assert.deepEqual(errors, []);
    console.log(`  practice-only copy: played the computer, ${st.score.join('-')} after the first point`);
    await solo.close();

    // 2. Pointed at a match server on another origin: two players meet and play.
    pair = await openPair(browser, `${base}/online/`);
    assert.equal(new URL(pair.b.url()).pathname, '/online/', 'the invite link leads back to the copy');
    const score = (await playPoint(pair.a, pair.b)).score;
    assert.equal(game.lobby.rooms.get(pair.code)?.players.length, 2);
    assert.deepEqual(pair.errors, []);
    console.log(`  copy + match server elsewhere: two players playing, ${score.join('-')} after the first point`);

    // 3. The match server is asleep (free hosts do that): the page keeps
    //    knocking until it is up instead of giving up.
    const waiting = await context.newPage();
    await waiting.goto(`${base}/asleep/`);
    await waiting.click('#btn-quick');
    await waiting.waitForFunction(() => /Waking the game server/.test(document.getElementById('menu-status').textContent));
    // Meanwhile the computer opponent is still there, and choosing it stops the waiting.
    assert.ok(await waiting.evaluate(() => getComputedStyle(document.getElementById('btn-create')).pointerEvents === 'none'));
    const bored = await context.newPage();
    await bored.goto(`${base}/asleep/`);
    await bored.click('#btn-create');
    await bored.waitForFunction(() => /Waking the game server/.test(document.getElementById('menu-status').textContent));
    await bored.click('[data-level="medium"]');
    await bored.waitForSelector('body[data-screen="game"]');
    assert.equal(await bored.textContent('#name-opp'), 'Club bot');
    assert.equal(await bored.textContent('#menu-status'), '');

    late = createGameServer();
    await late.listen(latePort, '127.0.0.1');
    await waiting.waitForSelector('#wait:not([hidden])', { timeout: 20000 });
    assert.equal(await waiting.textContent('#wait-title'), 'Looking for an opponent');
    assert.equal(await waiting.textContent('#menu-status'), '');
    // The page that gave up waiting never turns up in the lobby.
    await sleep(3500);
    assert.equal(await bored.getAttribute('body', 'data-screen'), 'game');
    assert.equal(late.lobby.rooms.size, 0);
    console.log('  sleeping match server: the page waited for it, then joined the queue; the computer stayed playable meanwhile');
  } finally {
    await pair?.close();
    await context.close();
    await game.close();
    await late?.close();
    site.closeAllConnections();
    await new Promise((resolve) => site.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const shots = process.argv.includes('--shots');
if (shots) fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch();
try {
  console.log('browser test: two players, one room');
  await cleanRun(browser, shots);
  await laggyRun(browser, shots);
  await reconnectRun(browser, shots);
  await networkRun(browser);
  await staticRun(browser);
  console.log('browser test passed');
} finally {
  await browser.close();
}
