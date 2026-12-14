// End-to-end check in real browsers: two pages join one room and play each
// other with real mouse input, first on a clean connection, then with lag.
//
//   npm run test:browser
//
// Needs Playwright with Chromium available to Node (`npm i -D playwright`,
// or a global install on NODE_PATH).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createGameServer } from '../server/index.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const SHOTS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'shots');
const VIEW = { width: 640, height: 360 }; // small enough for software rendering at 60 fps
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs in the page: a probe the driver polls, and counters for the asserts.
async function installProbe() {
  const P = await import('/shared/physics.js');
  const C = await import('/shared/constants.js');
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

// Play one page with the mouse until its game is over.
async function drive(page, { vx = 0, vy = 0, missEvery = 0 }, deadline) {
  let lastShot = -1;
  let incoming = 0;
  let skip = false;
  let serveSince = 0;
  for (;;) {
    assert.ok(Date.now() < deadline, 'game did not finish in time');
    const st = await page.evaluate(([a, b]) => window.__probe(a, b), [vx, vy]);
    if (st.mode === 'over') return st;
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

async function openPair(browser, base) {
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
  await b.goto(`${base}?room=${code}`);
  for (const page of pages) {
    await page.waitForSelector('body[data-screen="game"]');
    await page.evaluate(installProbe);
    await page.mouse.move(VIEW.width / 2, VIEW.height * 0.7);
  }
  assert.equal(await a.textContent('#name-opp'), 'Bob');
  assert.equal(await b.textContent('#name-opp'), 'Ann');
  assert.equal(new URL(b.url()).search, '', 'invite code is cleared from the address bar');
  return { a, b, errors, close: () => Promise.all(contexts.map((c) => c.close())) };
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
    assert.ok(stats[0].oppMoved > 20 && stats[1].oppMoved > 20, 'paddle positions were relayed');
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

const shots = process.argv.includes('--shots');
if (shots) fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch();
try {
  console.log('browser test: two players, one room');
  await cleanRun(browser, shots);
  await laggyRun(browser, shots);
  console.log('browser test passed');
} finally {
  await browser.close();
}
