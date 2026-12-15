import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import WebSocket from 'ws';
import { createGameServer } from '../server/index.js';

const TIMING = {
  START_DELAY: 30,
  POINT_PAUSE: 30,
  RALLY_TIMEOUT: 250,
  SERVE_TIMEOUT: 400,
  RESUME_GRACE: 300,
  RESUME_DELAY: 30,
};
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
    // Cut the connection without a goodbye, as a lost network would.
    drop: () => new Promise((resolve) => { ws.once('close', resolve); ws.terminate(); }),
    closed: () => new Promise((resolve) => { ws.once('close', (code) => resolve(code)); }),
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
  assert.equal(sa.code, code);
  assert.notEqual(sa.token, sb.token);
  return { players: [a, b], start: sa, code, tokens: [sa.token, sb.token] };
}

// Take the serve and have the receiver miss it, so the server wins the point.
async function winServe(players) {
  const { server, seq } = await players[0].next('serve');
  await players[1].next('serve');
  players[server].send({ t: 'hit', seq, ...HIT, serve: 1 });
  await players[1 - server].next('hit');
  players[1 - server].send({ t: 'res', seq, o: 'miss' });
  const point = await players[0].next('point');
  await players[1].next('point');
  return point;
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

test('the network address for invite links is only given to the local page', async () => {
  // Asked from this machine by name or loopback address: a list of http URLs on this port.
  const local = await fetch(`http://127.0.0.1:${port}/lan`);
  assert.equal(local.status, 200);
  const { urls } = await local.json();
  assert.ok(Array.isArray(urls));
  for (const url of urls) {
    assert.match(url, new RegExp(`^http://\\d+\\.\\d+\\.\\d+\\.\\d+:${port}/$`));
    assert.doesNotMatch(url, /127\.0\.0\.1/);
  }
  // Asked for under any other host name (a proxy in front, a public address): nothing.
  const status = await new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: '/lan', headers: { Host: 'game.example.com' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      })
      .on('error', reject);
  });
  assert.equal(status, 404);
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

test('when a player leaves the other is told at once and the room is gone', async () => {
  const { players: [a, b], code } = await match();
  a.send({ t: 'leave' });
  await b.next('left', 150);
  b.send({ t: 'join', name: 'Bob', code });
  assert.match((await b.next('err')).msg, /No room/);
  assert.ok(!game.lobby.rooms.has(code));
  await Promise.all([a.close(), b.close()]);
});

test('a dropped player can come back: the point is replayed and the score kept', async () => {
  const { players: [a, b], code, tokens } = await match();
  const first = await winServe([a, b]);
  const { server, seq } = await a.next('serve');
  await b.next('serve');
  const players = [a, b];
  players[server].send({ t: 'hit', seq, ...HIT, serve: 1 });
  await players[1 - server].next('hit');

  // Ann's connection dies in the middle of the rally.
  await a.drop();
  assert.deepEqual(await b.next('away'), { t: 'away', grace: TIMING.RESUME_GRACE });
  b.send({ t: 'res', seq, o: 'miss' }); // nothing counts while the match is on hold
  b.send({ t: 'hit', seq: seq + 1, ...HIT, serve: 0 });
  assert.ok(await b.none('point', 40));

  const a2 = await client();
  a2.send({ t: 'resume', code, token: tokens[0] });
  const resumed = await a2.next('resumed');
  assert.equal(resumed.you, 0);
  assert.deepEqual(resumed.names, ['Ann', 'Bob']);
  assert.deepEqual(resumed.score, first.score);
  assert.equal(resumed.server, server);
  assert.equal(resumed.token, tokens[0]);
  await b.next('back');

  // Same server, next shot number: the interrupted point starts again.
  const again = await a2.next('serve');
  assert.deepEqual(again, { t: 'serve', server, seq: seq + 1 });
  assert.deepEqual(await b.next('serve'), again);
  const now = [a2, b];
  now[server].send({ t: 'hit', seq: again.seq, ...HIT, serve: 1 });
  await now[1 - server].next('hit');
  now[1 - server].send({ t: 'res', seq: again.seq, o: 'miss' });
  const point = await a2.next('point');
  assert.equal(point.score[0] + point.score[1], 2);
  assert.ok(await b.none('left', TIMING.RESUME_GRACE + 60)); // the old grace timer is gone
  await Promise.all([a2.close(), b.close()]);
});

test('a seat that is not reclaimed in time ends the match', async () => {
  const { players: [a, b], code, tokens } = await match();
  await a.drop();
  await b.next('away');
  assert.ok(await b.none('left', TIMING.RESUME_GRACE - 120));
  await b.next('left', 400);
  assert.ok(!game.lobby.rooms.has(code));
  const late = await client();
  late.send({ t: 'resume', code, token: tokens[0] });
  assert.match((await late.next('err')).msg, /ended/);
  await Promise.all([b.close(), late.close()]);
});

test('resume needs the right room and the right token', async () => {
  const { players: [a, b], code, tokens } = await match();
  const c = await client();
  c.send({ t: 'resume', code, token: 'not-the-token' });
  assert.match((await c.next('err')).msg, /ended/);
  c.send({ t: 'resume', code: 'ZZZZ', token: tokens[0] });
  assert.match((await c.next('err')).msg, /ended/);
  c.send({ t: 'resume', code });
  assert.match((await c.next('err')).msg, /ended/);
  c.send({ t: 'resume', code, token: 0 });
  assert.match((await c.next('err')).msg, /ended/);
  // Resuming the seat you already hold changes nothing.
  a.send({ t: 'resume', code, token: tokens[0] });
  assert.ok(await b.none('back', 60));
  assert.ok(await a.none('resumed', 10));
  // Nobody was disturbed.
  assert.ok(await b.none('away', 10));
  await winServe([a, b]);
  await Promise.all([a.close(), b.close(), c.close()]);
});

test('a new connection takes over a seat whose old socket still looks alive', async () => {
  const { players: [a, b], code, tokens } = await match();
  const { server, seq } = await a.next('serve');
  await b.next('serve');
  const gone = a.closed();
  const a2 = await client();
  a2.send({ t: 'resume', code, token: tokens[0] });
  await a2.next('resumed');
  await b.next('back');
  assert.equal(await gone, 4001);
  assert.ok(await b.none('away', 40));
  assert.deepEqual(await b.next('serve'), { t: 'serve', server, seq });
  await a2.next('serve');
  await Promise.all([a2.close(), b.close()]);
});

test('both players can drop and return; play waits for the second', async () => {
  const { players: [a, b], code, tokens } = await match();
  await a.drop();
  await b.drop();
  const b2 = await client();
  b2.send({ t: 'resume', code, token: tokens[1] });
  assert.equal((await b2.next('resumed')).you, 1);
  const away = await b2.next('away');
  assert.ok(away.grace > 0 && away.grace <= TIMING.RESUME_GRACE);
  assert.ok(await b2.none('serve', 80));
  const a2 = await client();
  a2.send({ t: 'resume', code, token: tokens[0] });
  await a2.next('resumed');
  await b2.next('back');
  await a2.next('serve');
  await b2.next('serve');
  await Promise.all([a2.close(), b2.close()]);
});

test('a seat only gets so many reconnects per game', async () => {
  const { players: [a, b], code, tokens } = await match();
  let mine = a;
  for (let i = 0; i < 4; i++) {
    await mine.drop();
    await b.next('away');
    mine = await client();
    mine.send({ t: 'resume', code, token: tokens[0] });
    await mine.next('resumed');
    await b.next('back');
  }
  await mine.drop();
  await b.next('left', 150); // the fifth drop forfeits straight away
  assert.ok(!game.lobby.rooms.has(code));
  await b.close();
});

test('after the game is over a dropped connection simply ends the room', async () => {
  const { players: [a, b], code } = await match();
  let over = false;
  while (!over) {
    const { server, seq } = await a.next('serve', 3000);
    if (server === 0) a.send({ t: 'hit', seq, ...HIT, serve: 1 });
    over = (await a.next('point', 3000)).over;
  }
  await a.drop();
  await b.next('left', 150);
  assert.ok(!game.lobby.rooms.has(code));
  await b.close();
});

test('reactions are relayed, checked and rate limited', async () => {
  const { players: [a, b] } = await match();
  a.send({ t: 'emote', id: 2 });
  assert.deepEqual(await b.next('emote'), { t: 'emote', id: 2 });
  a.send({ t: 'emote', id: 1 }); // too soon after the last one
  b.send({ t: 'emote', id: 99 });
  b.send({ t: 'emote', id: '1' });
  b.send({ t: 'emote', id: 1.5 });
  b.send({ t: 'emote' });
  assert.ok(await b.none('emote', 80));
  assert.ok(await a.none('emote', 10));
  b.send({ t: 'emote', id: 0 });
  assert.deepEqual(await a.next('emote'), { t: 'emote', id: 0 });
  const alone = await client();
  alone.send({ t: 'emote', id: 0 }); // not in a match: ignored
  alone.send({ t: 'ping', c: 1, rtt: 0 });
  await alone.next('pong');
  await Promise.all([a.close(), b.close(), alone.close()]);
});

test('ping echoes the client clock and reports the opponent latency', async () => {
  const { players: [a, b] } = await match();
  b.send({ t: 'ping', c: 1, rtt: 80 });
  await b.next('pong');
  a.send({ t: 'ping', c: 42, rtt: 30 });
  assert.deepEqual(await a.next('pong'), { t: 'pong', c: 42, peer: 80 });
  await Promise.all([a.close(), b.close()]);
});

test('a full server turns new connections away and shuts down cleanly', async () => {
  const small = createGameServer({ maxClients: 2, timing: TIMING });
  const smallPort = await small.listen(0, '127.0.0.1');
  const open = () =>
    new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${smallPort}/ws`);
      ws.once('open', () => resolve(ws));
    });
  const [one, two] = [await open(), await open()];
  const three = await open();
  assert.equal(await new Promise((resolve) => three.once('close', resolve)), 1013);
  // The two that got in can still play.
  const got = new Promise((resolve) => two.once('message', (d) => resolve(JSON.parse(d.toString()))));
  one.send(JSON.stringify({ t: 'quick', name: 'A' }));
  two.send(JSON.stringify({ t: 'quick', name: 'B' }));
  assert.equal((await got).t, 'start');
  const cut = new Promise((resolve) => one.once('close', resolve));
  await small.close();
  assert.equal(small.lobby.rooms.size, 0);
  await cut; // players are disconnected rather than left hanging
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
