// Stress test: a crowd of simulated players on one server for a while. They
// play whole games at the protocol level while connections drop and come
// back, players walk out, and junk is thrown at the server. It checks that
// the server stays up, keeps every score straight, never stalls, and ends
// with no rooms, no timers and no extra memory.
//
//   npm run test:soak                                  150 pairs for 20 s
//   SOAK_PAIRS=500 SOAK_SECONDS=120 npm run test:soak

import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createGameServer } from '../server/index.js';

const PLAYERS = (Number(process.env.SOAK_PAIRS) || 150) * 2;
const SECONDS = Number(process.env.SOAK_SECONDS) || 20;
const POINTS = 3;
const TIMING = {
  START_DELAY: 20,
  POINT_PAUSE: 20,
  RALLY_TIMEOUT: 400,
  SERVE_TIMEOUT: 600,
  RESUME_GRACE: 500,
  RESUME_DELAY: 20,
};
const HIT = { p: [0.1, 0.3, 1.44], v: [0.5, -0.3, -2.7] };
const OUTCOMES = ['miss', 'miss', 'double', 'net', 'out', 'own'];
const JUNK = [
  'not json',
  '{"t":"hit"}',
  '{"t":"hit","seq":"x","p":[1,2,3],"v":[1,2,3]}',
  '{"t":"hit","seq":1,"p":[1e99,0,0],"v":[0,0,0],"serve":1}',
  '{"t":"res","seq":-1,"o":"miss"}',
  '{"t":"res","seq":1,"o":"banana"}',
  '{"t":"emote","id":99}',
  '{"t":"pad","x":"left","y":null}',
  '{"t":"resume"}',
  '{"t":"nonsense","deep":{"deeper":[[[[]]]]}}',
  '[]',
  'null',
  '"x"',
];

const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const mb = (bytes) => (bytes / 1048576).toFixed(1);

const stats = {
  sent: 0, received: 0, gamesStarted: 0, gamesFinished: 0, points: 0,
  drops: 0, resumed: 0, tooLate: 0, takeovers: 0, walkouts: 0, junk: 0,
};
const failures = [];
const fail = (text) => {
  if (failures.length < 20) failures.push(text);
};

// The server reports a handler that threw with console.error: there must be none.
const serverErrors = [];
const realError = console.error;
console.error = (...args) => {
  serverErrors.push(args.map(String).join(' '));
};

const game = createGameServer({ points: POINTS, timing: TIMING, maxClients: PLAYERS * 3 });
const port = await game.listen(0, '127.0.0.1');
const url = `ws://127.0.0.1:${port}/ws`;
let running = true;

class Sim {
  constructor(id) {
    this.name = `P${id}`;
    this.ws = null;
    this.seat = null; // { code, token } while in a match
    this.me = -1;
    this.sum = -1; // points played in the current game, as far as this player knows
    this.connect(false);
  }

  later(ms, fn) {
    const ws = this.ws;
    setTimeout(() => {
      if (running && this.ws === ws) fn(); // not if the connection was replaced meanwhile
    }, ms);
  }

  connect(resume) {
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.on('open', () => {
      if (resume && this.seat) this.send({ t: 'resume', ...this.seat });
      else this.queue();
    });
    ws.on('message', (data) => {
      if (this.ws === ws) this.receive(JSON.parse(data.toString()));
    });
    ws.on('close', (code) => {
      // Only we close connections in this test; the server should not.
      if (this.ws === ws && running) fail(`${this.name}: the server closed a live connection (code ${code})`);
    });
    ws.on('error', () => {});
  }

  send(msg) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
    stats.sent += 1;
  }

  queue() {
    this.seat = null;
    this.sum = -1;
    this.send({ t: 'quick', name: this.name });
  }

  receive(m) {
    stats.received += 1;
    switch (m.t) {
      case 'start':
      case 'resumed':
        if (m.t === 'start' && m.you === 0) stats.gamesStarted += 1;
        if (m.t === 'resumed') stats.resumed += 1;
        if (typeof m.token !== 'string' || typeof m.code !== 'string') fail(`${m.t} without a seat`);
        this.me = m.you;
        this.seat = { code: m.code, token: m.token };
        this.sum = m.score[0] + m.score[1];
        break;
      case 'serve':
        if (m.server === this.me) {
          this.later(rand(2, 30), () => this.send({ t: 'hit', seq: m.seq, ...HIT, serve: 1 }));
        }
        break;
      case 'hit':
        this.later(rand(2, 30), () => {
          if (Math.random() < 0.6) this.send({ t: 'hit', seq: m.seq + 1, ...HIT, serve: 0 });
          else this.send({ t: 'res', seq: m.seq, o: pick(OUTCOMES) });
        });
        break;
      case 'point': {
        if (this.me === 0) stats.points += 1;
        const [a, b] = m.score;
        // Exactly one point is added each time, and a game ends when it should.
        if (this.sum >= 0 && a + b !== this.sum + 1) fail(`score jumped from ${this.sum} points to ${a}-${b}`);
        this.sum = a + b;
        const won = Math.max(a, b) >= POINTS && Math.abs(a - b) >= 2;
        if (m.over !== won) fail(`over=${m.over} at ${a}-${b}`);
        if (m.winner !== 0 && m.winner !== 1) fail(`bad winner ${m.winner}`);
        if (m.over) {
          if (this.me === 0) stats.gamesFinished += 1;
          this.sum = -1;
          this.later(rand(5, 40), () => (Math.random() < 0.6 ? this.send({ t: 'rematch' }) : this.queue()));
        }
        break;
      }
      case 'left':
        this.later(rand(5, 40), () => this.queue());
        break;
      case 'err':
        // Came back for a seat that is gone: look for a new game.
        stats.tooLate += 1;
        this.queue();
        break;
      default:
    }
  }

  // Something goes wrong for this player.
  chaos() {
    const roll = Math.random();
    const old = this.ws;
    if (!old) return; // already disconnected, on its way back
    if (roll < 0.3 && this.seat) {
      // The connection dies and comes back in time for its seat.
      stats.drops += 1;
      this.ws = null;
      old.terminate();
      setTimeout(() => running && this.connect(true), rand(20, 300));
    } else if (roll < 0.4 && this.seat) {
      // ...or comes back too late.
      stats.drops += 1;
      this.ws = null;
      old.terminate();
      setTimeout(() => running && this.connect(true), TIMING.RESUME_GRACE + rand(80, 300));
    } else if (roll < 0.5 && this.seat) {
      // A new connection claims the seat while the old one is still open.
      stats.takeovers += 1;
      this.connect(true);
      setTimeout(() => old.terminate(), 400); // the server closes it first; make sure either way
    } else if (roll < 0.62) {
      // Walks out and joins the queue again as a stranger.
      stats.walkouts += 1;
      this.ws = null;
      old.terminate();
      this.seat = null;
      setTimeout(() => running && this.connect(false), rand(10, 100));
    } else {
      stats.junk += 1;
      for (let i = 0; i < 4; i++) this.send(pick(JUNK));
      this.send({ t: 'pad', x: rand(-1, 1), y: rand(0, 0.7) });
      this.send({ t: 'emote', id: 1 });
      this.send({ t: 'ping', c: 1, rtt: 20 });
    }
  }

  stop() {
    const ws = this.ws;
    this.ws = null;
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ t: 'leave' }));
      ws.close();
    } else {
      ws?.terminate();
    }
  }
}

globalThis.gc?.();
const heapBefore = process.memoryUsage().heapUsed;
console.log(`soak: ${PLAYERS} simulated players for ${SECONDS} s`);

const sims = Array.from({ length: PLAYERS }, (_, i) => new Sim(i));
const chaos = setInterval(() => {
  // About 4% of the crowd has something go wrong every 100 ms.
  for (let i = 0; i < Math.ceil(PLAYERS / 25); i++) pick(sims).chaos();
}, 100);

let maxRooms = 0;
const finishedAt = []; // games finished by each second, to spot a stall
for (let second = 1; second <= SECONDS; second++) {
  await sleep(1000);
  maxRooms = Math.max(maxRooms, game.lobby.rooms.size);
  finishedAt.push(stats.gamesFinished);
  const health = await fetch(`http://127.0.0.1:${port}/healthz`).then((res) => res.text(), () => 'no answer');
  if (health !== 'ok') fail(`health check at ${second} s: ${health}`);
}

clearInterval(chaos);
running = false;
for (const sim of sims) sim.stop();
// Seats of players who were mid-drop are held for the grace period, then go.
await sleep(TIMING.RESUME_GRACE + 600);
const roomsLeft = game.lobby.rooms.size;
const queueLeft = game.lobby.waiting;
globalThis.gc?.();
await sleep(100);
globalThis.gc?.();
const heapAfter = process.memoryUsage().heapUsed;
await game.close();
console.error = realError;

const perSecond = finishedAt.map((n, i) => n - (finishedAt[i - 1] ?? 0));
console.log(`  games: ${stats.gamesStarted} started, ${stats.gamesFinished} finished, ${stats.points} points`);
console.log(`  messages: ${stats.sent} sent, ${stats.received} received (${Math.round((stats.sent + stats.received) / SECONDS)} per second)`);
console.log(
  `  trouble made: ${stats.drops} dropped connections (${stats.resumed} seats taken back, ${stats.tooLate} too late), ` +
    `${stats.takeovers} takeovers, ${stats.walkouts} walkouts, ${stats.junk} bursts of junk`,
);
console.log(`  rooms: ${maxRooms} at the busiest, ${roomsLeft} left at the end`);
console.log(`  games finished per second: least ${Math.min(...perSecond)}, most ${Math.max(...perSecond)}`);
console.log(`  heap: ${mb(heapBefore)} MB before, ${mb(heapAfter)} MB after${globalThis.gc ? '' : ' (run with --expose-gc for a fair reading)'}`);

assert.deepEqual(failures, [], 'players saw something wrong');
assert.deepEqual(serverErrors, [], 'the server reported errors');
assert.ok(stats.gamesFinished > PLAYERS / 4, 'few games were finished: the server is too slow or stuck');
assert.ok(Math.min(...perSecond.slice(1)) > 0, 'there was a second in which no game finished');
assert.ok(stats.resumed > 0 && stats.tooLate > 0 && stats.takeovers > 0, 'the trouble did not happen');
assert.equal(roomsLeft, 0, 'rooms were left behind');
assert.equal(queueLeft, null, 'a player was left in the queue');
if (globalThis.gc) {
  assert.ok(heapAfter - heapBefore < 20 * 1048576, `memory grew by ${mb(heapAfter - heapBefore)} MB`);
}
console.log('soak test passed');
// Nothing should be keeping the process alive now.
setTimeout(() => {
  realError('soak: the process did not exit by itself: something is still running');
  process.exit(1);
}, 4000).unref();
