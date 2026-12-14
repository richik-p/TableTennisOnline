// Practice mode. Stands in for both the server and a remote opponent, behind
// the same interface as net.js: it keeps the score and plays a computer
// opponent whose paddle has to actually get to the ball.

import { PADDLE, SERVE, SWING, TIMING, RULES } from '../shared/constants.js';
import { swingShot, serveShot, predictShot, clamp } from '../shared/physics.js';
import { newGame, awardPoint, pointWinner } from '../shared/rules.js';

// speed: paddle speed (m/s). react: delay before it starts moving (s).
// error: how far off its read of the ball is (m, std dev on a slow ball).
const LEVELS = {
  easy: { name: 'Rookie bot', speed: 1.8, react: 0.34, error: 0.06, power: [0.2, 0.5], aim: 0.3 },
  medium: { name: 'Club bot', speed: 2.8, react: 0.24, error: 0.04, power: [0.3, 0.78], aim: 0.5 },
  hard: { name: 'Pro bot', speed: 4.2, react: 0.15, error: 0.032, power: [0.45, 1.0], aim: 0.64 },
};

const HOME = { x: 0, y: 0.26 };
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
// Normally distributed noise, mean 0 and standard deviation 1.
const noise = () =>
  Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

export class LocalLink {
  /** getPlayerX: where the human's paddle is, so the bot can aim away from it. */
  constructor({ level = 'medium', name = 'You', getPlayerX = () => 0 } = {}) {
    this.level = LEVELS[level] ?? LEVELS.medium;
    this.playerName = name;
    this.getPlayerX = getPlayerX;
    this.handlers = {};
    this.delay = 0;
    this.clock = 0;
    this.queue = []; // { at, fn }
    this.firstServer = 0;
    // The bot's paddle in its own frame (it too thinks it stands at +z).
    this.bot = { x: HOME.x, y: HOME.y, tx: HOME.x, ty: HOME.y, wait: 0 };
    this.closed = false;
  }

  emit(type, msg = {}) {
    if (!this.closed) this.handlers[type]?.(msg);
  }

  later(seconds, fn) {
    this.queue.push({ at: this.clock + seconds, fn });
  }

  start() {
    this.game = newGame(this.firstServer, RULES.POINTS);
    this.shot = 0;
    this.lastHitter = -1;
    this.queue.length = 0;
    this.emit('start', {
      you: 0,
      names: [this.playerName, this.level.name],
      points: this.game.points,
      server: this.game.server,
      score: this.game.score,
    });
    this.later(TIMING.START_DELAY / 1000, () => this.openServe());
  }

  openServe() {
    this.bot.tx = HOME.x;
    this.bot.ty = HOME.y;
    this.emit('serve', { server: this.game.server, seq: this.shot + 1 });
    if (this.game.server === 1) {
      this.bot.tx = rand(-0.4, 0.4);
      this.later(rand(0.9, 1.6), () => this.botServe());
    }
  }

  award(winner, outcome, hitter) {
    awardPoint(this.game, winner);
    this.queue.length = 0;
    this.emit('point', {
      winner,
      o: outcome,
      hitter,
      score: this.game.score,
      server: this.game.server,
      over: this.game.over,
    });
    if (!this.game.over) this.later(TIMING.POINT_PAUSE / 1000, () => this.openServe());
  }

  // ---- what the player's game sends ----

  sendPad() {}

  /** The player hit the ball: work out how it ends and what the bot does. */
  sendHit(hit) {
    this.shot = hit.seq;
    this.lastHitter = 0;
    const ball = { x: hit.p[0], y: hit.p[1], z: hit.p[2], vx: hit.v[0], vy: hit.v[1], vz: hit.v[2] };
    const res = predictShot(ball, -1, !!hit.serve);
    if (res.outcome !== 'reach') {
      this.later(res.t, () => this.award(pointWinner(0, res.outcome), res.outcome, 0));
      return;
    }
    // In the bot's frame the ball arrives at (-x, y). It reads the shot after a
    // reaction delay, and not perfectly: faster balls are read worse.
    const L = this.level;
    const speed = Math.hypot(ball.vx, ball.vz);
    const spread = L.error * (0.55 + speed / 5);
    const arrive = { x: -res.x, y: res.y };
    this.bot.wait = L.react;
    this.bot.tx = clamp(arrive.x + noise() * spread, -PADDLE.X_MAX, PADDLE.X_MAX);
    this.bot.ty = clamp(arrive.y + noise() * spread, PADDLE.Y_MIN, PADDLE.Y_MAX);
    this.later(res.t, () => this.botReturn(arrive, res.z));
  }

  sendResult(seq, outcome) {
    if (seq !== this.shot || this.lastHitter !== 1) return;
    this.award(pointWinner(1, outcome), outcome, 1);
  }

  rematch() {
    this.firstServer = 1 - this.firstServer;
    this.start();
  }

  leave() {
    this.closed = true;
    this.queue.length = 0;
  }

  // ---- the bot ----

  botReturn(arrive, z) {
    const bot = this.bot;
    if (Math.hypot(arrive.x - bot.x, arrive.y - bot.y) > PADDLE.HIT_R) {
      this.later(0.1, () => this.award(0, 'miss', 0));
      return;
    }
    const L = this.level;
    const ball = { x: arrive.x, y: arrive.y, z: -z };
    const power = rand(L.power[0], L.power[1]);
    // Aim away from the player. Their paddle x is in their frame; flip it.
    const away = -this.getPlayerX() >= 0 ? -1 : 1;
    const wantX = Math.random() < 0.7 ? away * rand(0.15, L.aim) : rand(-L.aim, L.aim);
    const v = swingShot(ball, {
      x: bot.x,
      y: bot.y,
      vx: (wantX - ball.x * SWING.POS_AIM) / SWING.AIM,
      vy: (power - SWING.BASE_POWER) * SWING.V_FULL,
    });
    this.hitFromBot(ball, v, 0);
    bot.tx = HOME.x;
    bot.ty = HOME.y;
    bot.wait = 0.12;
  }

  botServe() {
    const bot = this.bot;
    const ball = { x: clamp(bot.x, -SERVE.X_MAX, SERVE.X_MAX), y: SERVE.Y, z: SERVE.Z };
    const v = serveShot(ball, { x: bot.x, y: bot.y, vx: rand(-2.5, 2.5), vy: rand(-0.8, 1.4) });
    this.hitFromBot(ball, v, 1);
  }

  hitFromBot(ball, v, serve) {
    this.shot += 1;
    this.lastHitter = 1;
    this.emit('hit', { seq: this.shot, p: [ball.x, ball.y, ball.z], v: [v.vx, v.vy, v.vz], serve });
  }

  update(dt) {
    if (this.closed) return;
    this.clock += dt;
    // Run whatever is due. Handlers may queue more or clear the queue.
    for (;;) {
      const i = this.queue.findIndex((q) => q.at <= this.clock);
      if (i < 0) break;
      this.queue.splice(i, 1)[0].fn();
    }
    const bot = this.bot;
    if (bot.wait > 0) {
      bot.wait -= dt;
    } else {
      const dx = bot.tx - bot.x;
      const dy = bot.ty - bot.y;
      const dist = Math.hypot(dx, dy);
      const step = this.level.speed * dt;
      if (dist <= step) {
        bot.x = bot.tx;
        bot.y = bot.ty;
      } else {
        bot.x += (dx / dist) * step;
        bot.y += (dy / dist) * step;
      }
    }
    this.emit('pad', { x: bot.x, y: bot.y });
  }
}

