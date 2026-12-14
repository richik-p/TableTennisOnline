// Matchmaking and match state. Transport-agnostic: a player is anything with
// a send(object) function, so this can be driven by sockets or by tests.

import { TIMING, RULES, FAULTS } from '../shared/constants.js';
import { newGame, awardPoint, pointWinner } from '../shared/rules.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
const REPORTABLE = new Set([...FAULTS, 'miss', 'double']);

function cleanName(raw) {
  const name = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 16);
  return name || 'Player';
}

function num(v, limit) {
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit ? v : null;
}

function vec3(a, limit) {
  if (!Array.isArray(a) || a.length !== 3) return null;
  const out = [num(a[0], limit), num(a[1], limit), num(a[2], limit)];
  return out.includes(null) ? null : out;
}

class Room {
  constructor(lobby, code) {
    this.lobby = lobby;
    this.code = code;
    this.players = [];
    this.state = 'waiting'; // waiting | playing | over
    this.phase = 'idle'; // idle | pause | serve | rally
    this.game = null;
    this.firstServer = Math.random() < 0.5 ? 0 : 1;
    this.shot = 0; // number of the last accepted hit
    this.lastHitter = -1;
    this.rematch = [false, false];
    this.timer = null;
  }

  get full() {
    return this.players.length >= 2;
  }

  other(player) {
    return this.players[1 - player.index] ?? null;
  }

  broadcast(msg) {
    for (const p of this.players) p.send(msg);
  }

  after(ms, fn) {
    clearTimeout(this.timer);
    this.timer = setTimeout(fn, ms);
  }

  add(player) {
    player.index = this.players.length;
    player.room = this;
    this.players.push(player);
    if (this.full) this.start();
  }

  start() {
    this.state = 'playing';
    this.phase = 'pause';
    this.game = newGame(this.firstServer, this.lobby.points);
    this.rematch = [false, false];
    this.lastHitter = -1;
    const names = this.players.map((p) => p.name);
    for (const p of this.players) {
      p.send({
        t: 'start',
        you: p.index,
        names,
        points: this.game.points,
        server: this.game.server,
        score: this.game.score,
      });
    }
    this.after(this.lobby.timing.START_DELAY, () => this.openServe());
  }

  openServe() {
    this.phase = 'serve';
    const server = this.game.server;
    this.broadcast({ t: 'serve', server, seq: this.shot + 1 });
    // Whoever sits on the ball loses the point.
    this.after(this.lobby.timing.SERVE_TIMEOUT, () => this.award(1 - server, 'timeout', server));
  }

  onHit(player, msg) {
    if (this.state !== 'playing' || msg.seq !== this.shot + 1) return;
    const serve = !!msg.serve;
    if (this.phase === 'serve') {
      if (!serve || player.index !== this.game.server) return;
    } else if (this.phase === 'rally') {
      if (serve || player.index !== 1 - this.lastHitter) return;
    } else {
      return;
    }
    const p = vec3(msg.p, 10);
    const v = vec3(msg.v, 40);
    if (!p || !v) return;

    this.shot = msg.seq;
    this.lastHitter = player.index;
    this.phase = 'rally';
    this.other(player)?.send({ t: 'hit', seq: this.shot, p, v, serve: serve ? 1 : 0 });
    // If the receiver's client goes quiet, the hitter takes the point.
    const hitter = player.index;
    this.after(this.lobby.timing.RALLY_TIMEOUT, () => this.award(hitter, 'timeout', hitter));
  }

  // Only the player a shot was hit towards may say how it ended.
  onResult(player, msg) {
    if (this.state !== 'playing' || this.phase !== 'rally') return;
    if (msg.seq !== this.shot || player.index !== 1 - this.lastHitter) return;
    if (!REPORTABLE.has(msg.o)) return;
    this.award(pointWinner(this.lastHitter, msg.o), msg.o, this.lastHitter);
  }

  award(winner, outcome, hitter) {
    clearTimeout(this.timer);
    awardPoint(this.game, winner);
    this.phase = 'pause';
    this.broadcast({
      t: 'point',
      winner,
      o: outcome,
      hitter,
      score: this.game.score,
      server: this.game.server,
      over: this.game.over,
    });
    if (this.game.over) {
      this.state = 'over';
      this.phase = 'idle';
    } else {
      this.after(this.lobby.timing.POINT_PAUSE, () => this.openServe());
    }
  }

  onRematch(player) {
    if (this.state !== 'over' || this.rematch[player.index]) return;
    this.rematch[player.index] = true;
    if (this.rematch[0] && this.rematch[1]) {
      this.firstServer = 1 - this.firstServer;
      this.start();
    } else {
      this.other(player)?.send({ t: 'rematch' });
    }
  }

  // A player leaving ends the room for whoever is left.
  remove(player) {
    clearTimeout(this.timer);
    const other = this.other(player);
    for (const p of this.players) {
      p.room = null;
      p.index = -1;
    }
    this.players = [];
    this.state = 'closed';
    this.lobby.rooms.delete(this.code);
    other?.send({ t: 'left' });
  }
}

export class Lobby {
  constructor({ points = RULES.POINTS, timing = {} } = {}) {
    this.points = points;
    this.timing = { ...TIMING, ...timing };
    this.rooms = new Map();
    this.waiting = null; // the one player in the quick-match queue
  }

  /** Register a connection. `send` takes a plain object. */
  connect(send) {
    return { send, name: 'Player', room: null, index: -1, rtt: 0 };
  }

  disconnect(player) {
    this.leave(player);
  }

  leave(player) {
    if (this.waiting === player) this.waiting = null;
    player.room?.remove(player);
  }

  newCode() {
    for (;;) {
      let code = '';
      for (let i = 0; i < 4; i++) code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
      if (!this.rooms.has(code)) return code;
    }
  }

  createRoom() {
    const room = new Room(this, this.newCode());
    this.rooms.set(room.code, room);
    return room;
  }

  handle(player, msg) {
    if (!msg || typeof msg !== 'object') return;
    const room = player.room;
    switch (msg.t) {
      case 'pad': {
        if (!room || room.state === 'waiting') return;
        const x = num(msg.x, 5);
        const y = num(msg.y, 5);
        if (x !== null && y !== null) room.other(player)?.send({ t: 'pad', x, y });
        return;
      }
      case 'hit':
        room?.onHit(player, msg);
        return;
      case 'res':
        room?.onResult(player, msg);
        return;
      case 'ping': {
        const rtt = num(msg.rtt, 5000);
        if (rtt !== null) player.rtt = Math.max(0, rtt);
        const peer = room?.other(player)?.rtt ?? 0;
        player.send({ t: 'pong', c: msg.c, peer });
        return;
      }
      case 'quick': {
        this.leave(player);
        player.name = cleanName(msg.name);
        if (this.waiting) {
          const first = this.waiting;
          this.waiting = null;
          const made = this.createRoom();
          made.add(first);
          made.add(player);
        } else {
          this.waiting = player;
          player.send({ t: 'queued' });
        }
        return;
      }
      case 'create': {
        this.leave(player);
        player.name = cleanName(msg.name);
        const made = this.createRoom();
        made.add(player);
        player.send({ t: 'room', code: made.code });
        return;
      }
      case 'join': {
        this.leave(player);
        player.name = cleanName(msg.name);
        const code = String(msg.code ?? '').trim().toUpperCase();
        const target = this.rooms.get(code);
        if (!target) player.send({ t: 'err', msg: 'No room with that code.' });
        else if (target.full) player.send({ t: 'err', msg: 'That room is already full.' });
        else target.add(player);
        return;
      }
      case 'rematch':
        room?.onRematch(player);
        return;
      case 'cancel':
      case 'leave':
        this.leave(player);
        return;
      default:
    }
  }
}
