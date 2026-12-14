// Matchmaking and match state. Transport-agnostic: a player is anything with
// a send(object) function, so this can be driven by sockets or by tests.

import { randomBytes } from 'node:crypto';
import { TIMING, RULES, FAULTS, EMOTES } from '../shared/constants.js';
import { newGame, awardPoint, pointWinner } from '../shared/rules.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
const REPORTABLE = new Set([...FAULTS, 'miss', 'double']);
const MAX_DROPS = 4; // reconnects a seat gets per game; after that a drop forfeits
const EMOTE_GAP_MS = 700;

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
    this.phase = 'idle'; // idle | pause | serve | rally | hold
    this.game = null;
    this.firstServer = Math.random() < 0.5 ? 0 : 1;
    this.shot = 0; // number of the last accepted hit
    this.lastHitter = -1;
    this.rematch = [false, false];
    this.timer = null;
    // Reconnecting. Each seat has a secret that lets its player back in, and
    // a grace timer that runs while that player is disconnected.
    this.tokens = [];
    this.away = [null, null];
    this.awayUntil = [0, 0];
    this.drops = [0, 0];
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
    this.tokens.push(randomBytes(12).toString('base64url'));
    if (this.full) this.start();
  }

  // Everything a client needs to show the match, from one player's side.
  hello(player, type) {
    return {
      t: type,
      you: player.index,
      names: this.players.map((p) => p.name),
      points: this.game.points,
      server: this.game.server,
      score: this.game.score,
      code: this.code,
      token: this.tokens[player.index],
    };
  }

  start() {
    this.state = 'playing';
    this.phase = 'pause';
    this.game = newGame(this.firstServer, this.lobby.points);
    this.rematch = [false, false];
    this.drops = [0, 0];
    this.lastHitter = -1;
    for (const p of this.players) p.send(this.hello(p, 'start'));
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

  // Stop the point in progress. It is replayed once both players are here.
  hold() {
    clearTimeout(this.timer);
    this.phase = 'hold';
  }

  // A player's connection dropped. Mid-game their seat is kept for a while;
  // otherwise, or if it keeps happening, it counts as leaving.
  drop(player) {
    if (this.state === 'closed') return;
    const i = player.index;
    const grace = this.lobby.timing.RESUME_GRACE;
    if (this.state !== 'playing' || !(grace > 0) || this.drops[i] >= MAX_DROPS) {
      this.remove(player);
      return;
    }
    this.drops[i] += 1;
    this.hold();
    this.awayUntil[i] = Date.now() + grace;
    this.away[i] = setTimeout(() => this.remove(player), grace);
    this.other(player)?.send({ t: 'away', grace });
  }

  // A new connection claims a seat with its token.
  resume(player, token) {
    const i = typeof token === 'string' ? this.tokens.indexOf(token) : -1;
    if (i < 0 || this.state !== 'playing') return false;
    const old = this.players[i];
    if (this.away[i] === null) {
      // The old connection still looks alive from here: the client noticed
      // the break first. That is a drop like any other.
      if (this.drops[i] >= MAX_DROPS) return false;
      this.drops[i] += 1;
    }
    clearTimeout(this.away[i]);
    this.away[i] = null;
    old.room = null;
    old.index = -1;
    old.kick?.();
    player.name = old.name;
    player.rtt = old.rtt;
    player.index = i;
    player.room = this;
    this.players[i] = player;
    this.hold();
    player.send(this.hello(player, 'resumed'));
    const j = 1 - i;
    if (this.away[j] !== null) {
      player.send({ t: 'away', grace: Math.max(0, this.awayUntil[j] - Date.now()) });
    } else {
      this.players[j].send({ t: 'back' });
      this.after(this.lobby.timing.RESUME_DELAY, () => this.openServe());
    }
    return true;
  }

  // A player leaving ends the room for whoever is left.
  remove(player) {
    clearTimeout(this.timer);
    for (const timer of this.away) clearTimeout(timer);
    this.away = [null, null];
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

  /**
   * Register a connection. `send` takes a plain object; `kick`, if given,
   * closes the connection (used when a newer one takes over its seat).
   */
  connect(send, kick) {
    return { send, kick, name: 'Player', room: null, index: -1, rtt: 0, lastEmote: 0 };
  }

  /** Stop every timer, so nothing fires (or keeps the process alive) after shutdown. */
  shutdown() {
    this.waiting = null;
    for (const room of this.rooms.values()) {
      clearTimeout(room.timer);
      for (const timer of room.away) clearTimeout(timer);
      room.state = 'closed';
    }
    this.rooms.clear();
  }

  /** The connection went away without saying goodbye. */
  disconnect(player) {
    if (this.waiting === player) this.waiting = null;
    player.room?.drop(player);
  }

  /** The player chose to leave. */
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
      case 'emote': {
        if (!room?.full) return;
        const now = Date.now();
        if (!Number.isInteger(msg.id) || msg.id < 0 || msg.id >= EMOTES.length) return;
        if (now - player.lastEmote < EMOTE_GAP_MS) return;
        player.lastEmote = now;
        room.other(player)?.send({ t: 'emote', id: msg.id });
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
      case 'resume': {
        const code = String(msg.code ?? '').trim().toUpperCase();
        // Already in that seat on this connection: nothing to do.
        if (room && room.code === code && room.tokens[player.index] === msg.token) return;
        this.leave(player);
        if (!this.rooms.get(code)?.resume(player, msg.token)) {
          player.send({ t: 'err', msg: 'That match has ended.' });
        }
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
