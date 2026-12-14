import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createGameServer } from '../server/index.js';

const TIMING = { START_DELAY: 30, POINT_PAUSE: 30, RALLY_TIMEOUT: 250, SERVE_TIMEOUT: 400 };
let game;
let port;

before(async () => {
  game = createGameServer({ points: 3, timing: TIMING });
  port = await game.listen(0, '127.0.0.1');
});
after(() => game.close());

// A socket client with an inbox you can await specific message types from.
async function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const inbox = [];
  const waiters = [];
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    const i = waiters.findIndex((w) => w.type === msg.t);
    if (i >= 0) waiters.splice(i, 1)[0].resolve(msg);
    else inbox.push(msg);
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return {
    ws,
    send: (msg) => ws.send(JSON.stringify(msg)),
    next(type, ms = 1500) {
      const i = inbox.findIndex((m) => m.t === type);
      if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out waiting for "${type}"`)), ms);
        waiters.push({ type, resolve: (m) => { clearTimeout(timer); resolve(m); } });
      });
    },
    // Resolves true if no message of this type turns up within ms.
    async none(type, ms = 120) {
      await new Promise((r) => setTimeout(r, ms));
      return !inbox.some((m) => m.t === type);
    },
    close: () => new Promise((resolve) => { ws.once('close', resolve); ws.close(); }),
  };
}

// Two clients in a started match, ordered so [0] has index 0.
async function match() {
  const a = await client();
  const b = await client();
  a.send({ t: 'create', name: 'Ann' });
  const { code } = await a.next('room');
  b.send({ t: 'join', name: 'Bob', code: code.toLowerCase() });
  const sa = await a.next('start');
  const sb = await b.next('start');
  assert.deepEqual(sa.names, ['Ann', 'Bob']);
  assert.equal(sa.you, 0);
  assert.equal(sb.you, 1);
  assert.equal(sa.points, 3);
  return { players: [a, b], start: sa, code };
}

const HIT = { p: [0.1, 0.3, 1.44], v: [0.5, -0.3, -2.7] };

test('static files: page, shared module, vendor allowlist, traversal', async () => {
  const get = (p, headers) => fetch(`http://127.0.0.1:${port}${p}`, { headers });
  const page = await get('/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(await page.text(), /<canvas/);
  const shared = await get('/shared/physics.js');
  assert.equal(shared.status, 200);
  assert.match(shared.headers.get('content-type'), /javascript/);
  assert.equal((await get('/vendor/three/three.module.js')).status, 200);
  assert.equal((await get('/vendor/three/three.cjs')).status, 404);
  assert.equal((await get('/%2e%2e/package.json')).status, 404);
  assert.equal((await get('/shared/%2e%2e/package.json')).status, 404);
  assert.equal((await get('/nope.js')).status, 404);
  assert.equal(await (await get('/healthz')).text(), 'ok');
  const etag = shared.headers.get('etag');
  assert.equal((await get('/shared/physics.js', { 'If-None-Match': etag })).status, 304);
});

test('join errors: unknown room and full room', async () => {
  const { players: [a, b], code } = await match();
  const c = await client();
  c.send({ t: 'join', name: 'Cy', code: 'ZZZZ' });
  assert.match((await c.next('err')).msg, /No room/);
  c.send({ t: 'join', name: 'Cy', code });
  assert.match((await c.next('err')).msg, /full/);
  await Promise.all([a.close(), b.close(), c.close()]);
});

test('quick match pairs two waiting players; cancel leaves the queue', async () => {
  const a = await client();
  const b = await client();
  const c = await client();
  a.send({ t: 'quick', name: 'A' });
  await a.next('queued');
  a.send({ t: 'cancel' });
  b.send({ t: 'quick', name: '  <b>Bee</b>  ' });
  await b.next('queued');
  c.send({ t: 'quick', name: '' });
  const start = await c.next('start');
  await b.next('start');
  assert.deepEqual(start.names, ['bBee/b', 'Player']); // markup stripped, empty name defaulted
  assert.ok(await a.none('start'));
  await Promise.all([a.close(), b.close(), c.close()]);
});

test('a full game: serve, rally, results, turn order, score and game over', async () => {
  const { players, start } = await match();
  const score = [0, 0];
  let server = start.server;
  let over = false;
  let first = true;

  // Player 0 wins every point, so the game ends 3-0.
  while (!over) {
    const sv = players[server];
    const rc = players[1 - server];
    const serve = await sv.next('serve');
    await rc.next('serve');
    assert.equal(serve.server, server);
    const seq = serve.seq;

    if (first) {
      // Out-of-turn and malformed hits are ignored.
      rc.send({ t: 'hit', seq, ...HIT, serve: 1 });
      sv.send({ t: 'hit', seq, ...HIT, serve: 0 });
      sv.send({ t: 'hit', seq: seq + 5, ...HIT, serve: 1 });
      sv.send({ t: 'hit', seq, p: [0, 0, 'x'], v: HIT.v, serve: 1 });
      sv.send({ t: 'hit', seq, p: HIT.p, v: [0, 0, 1e9], serve: 1 });
      assert.ok(await rc.none('hit', 60));
      assert.ok(await sv.none('hit', 10));
      // Paddle positions are relayed.
      sv.send({ t: 'pad', x: 0.25, y: 0.4 });
      assert.deepEqual(await rc.next('pad'), { t: 'pad', x: 0.25, y: 0.4 });
    }

    sv.send({ t: 'hit', seq, ...HIT, serve: 1 });
    assert.deepEqual(await rc.next('hit'), { t: 'hit', seq, ...HIT, serve: 1 });

    if (first) {
      sv.send({ t: 'hit', seq: seq + 1, ...HIT, serve: 0 }); // hitting twice in a row
      sv.send({ t: 'res', seq, o: 'net' }); // the hitter may not judge their own shot
      rc.send({ t: 'res', seq, o: 'banana' }); // not an outcome
      rc.send({ t: 'res', seq: seq - 1, o: 'miss' }); // stale shot number
      assert.ok(await sv.none('point', 60));
      assert.ok(await rc.none('hit', 10));
    }

    // Rally until player 0 has hit last, then player 1 misses.
    let last = seq;
    let hitter = server;
    if (hitter !== 0) {
      last += 1;
      hitter = 0;
      players[0].send({ t: 'hit', seq: last, ...HIT, serve: 0 });
      assert.equal((await players[1].next('hit')).seq, last);
    }
    players[1].send({ t: 'res', seq: last, o: 'miss' });
    const pa = await players[0].next('point');
    const pb = await players[1].next('point');
    assert.deepEqual(pa, pb);
    score[0] += 1;
    assert.equal(pa.winner, 0);
    assert.equal(pa.hitter, 0);
    assert.equal(pa.o, 'miss');
    assert.deepEqual(pa.score, score);
    assert.equal(pa.over, score[0] === 3);
    over = pa.over;
    server = pa.server;
    first = false;

    // Nothing more is accepted for a finished rally.
    players[1].send({ t: 'res', seq: last, o: 'miss' });
    players[1].send({ t: 'hit', seq: last + 1, ...HIT, serve: 0 });
    assert.ok(await players[0].none('point', 15));
  }
  assert.deepEqual(score, [3, 0]);
  assert.ok(await players[0].none('serve', 80)); // no more serves once the game is over
  await Promise.all(players.map((p) => p.close()));
});

test('a fault reported by the receiver gives the receiver the point', async () => {
  const { players, start } = await match();
  const sv = players[start.server];
  const rc = players[1 - start.server];
  const { seq } = await sv.next('serve');
  sv.send({ t: 'hit', seq, ...HIT, serve: 1 });
  await rc.next('hit');
  rc.send({ t: 'res', seq, o: 'net' });
  const point = await sv.next('point');
  assert.equal(point.winner, 1 - start.server);
  assert.equal(point.hitter, start.server);
  await Promise.all(players.map((p) => p.close()));
});

test('timeouts: an unanswered shot goes to the hitter, an untaken serve to the receiver', async () => {
  const { players, start } = await match();
  const sv = players[start.server];
  const rc = players[1 - start.server];
  const { seq } = await sv.next('serve');
  sv.send({ t: 'hit', seq, ...HIT, serve: 1 });
  const first = await rc.next('point');
  assert.equal(first.o, 'timeout');
  assert.equal(first.winner, start.server);

  const again = await sv.next('serve'); // same server: two serves each
  assert.equal(again.server, start.server);
  const second = await rc.next('point');
  assert.equal(second.o, 'timeout');
  assert.equal(second.winner, 1 - start.server);
  assert.deepEqual(second.score.slice().sort(), [1, 1]);
  await Promise.all(players.map((p) => p.close()));
});

test('rematch needs both players and swaps the first server', async () => {
  const { players, start } = await match();
  // Player 0 wins every point: their serves go unanswered, player 1 never serves.
  let over = false;
  while (!over) {
    const { server, seq } = await players[0].next('serve', 3000);
    if (server === 0) players[0].send({ t: 'hit', seq, ...HIT, serve: 1 });
    const point = await players[0].next('point', 3000);
    assert.equal(point.winner, 0);
    over = point.over;
  }
  players[0].send({ t: 'rematch' });
  await players[1].next('rematch');
  assert.ok(await players[0].none('start', 60));
  players[1].send({ t: 'rematch' });
  const restart = await players[0].next('start');
  assert.equal(restart.server, 1 - start.server);
  assert.deepEqual(restart.score, [0, 0]);
  await Promise.all(players.map((p) => p.close()));
});

test('when a player disconnects the other is told and the room is gone', async () => {
  const { players: [a, b], code } = await match();
  await a.close();
  await b.next('left');
  b.send({ t: 'join', name: 'Bob', code });
  assert.match((await b.next('err')).msg, /No room/);
  assert.equal(game.lobby.rooms.size, 0);
  await b.close();
});

test('ping echoes the client clock and reports the opponent latency', async () => {
  const { players: [a, b] } = await match();
  b.send({ t: 'ping', c: 1, rtt: 80 });
  await b.next('pong');
  a.send({ t: 'ping', c: 42, rtt: 30 });
  assert.deepEqual(await a.next('pong'), { t: 'pong', c: 42, peer: 80 });
  await Promise.all([a.close(), b.close()]);
});

test('garbage input does not break the server', async () => {
  const a = await client();
  a.ws.send('not json');
  a.ws.send('null');
  a.ws.send('[1,2,3]');
  a.send({ t: 'hit' });
  a.send({ t: 'res', seq: 1, o: 'miss' });
  a.send({ t: 'rematch' });
  a.send({ t: 'ping', c: 7, rtt: 'x' });
  assert.equal((await a.next('pong')).c, 7);
  await a.close();
});
