// The rally loop. Owns the local paddle and the ball as this player sees it,
// detects this player's hits, judges shots hit towards this player, and
// draws. It talks to its opponent through a "link" (net.js or local.js) and
// never cares which one.

import { PADDLE, PHYS, SERVE } from '../shared/constants.js';
import {
  makeBall,
  mirror,
  stepBall,
  swingShot,
  serveShot,
  Judge,
  predictShot,
  clamp,
  lerp,
} from '../shared/physics.js';

const PAD_SEND_MS = 33;
const VEL_WINDOW = 0.07; // seconds of paddle history a swing is measured over
const SWING_TIME = 0.22;
const SERVE_GRACE_MS = 300; // ignore presses right as the serve opens
const MAX_LAG = 0.6; // seconds of round trip we are willing to hide

const WON_TEXT = {
  net: 'Into the net',
  out: 'Out!',
  own: 'Fault',
  serve: 'Service fault',
  miss: 'Winner!',
  double: 'Double bounce',
  timeout: 'Time!',
};
const LOST_TEXT = {
  net: 'Into the net',
  out: 'Out!',
  own: 'Fault',
  serve: 'Service fault',
  miss: 'Missed',
  double: 'Double bounce',
  timeout: 'Too slow',
};

export class Game {
  constructor({ scene, input, sound, ui }) {
    this.scene = scene;
    this.input = input;
    this.sound = sound;
    this.ui = ui;
    this.link = null;

    this.mode = 'idle'; // idle | ready | serve | rally | pause | over
    this.me = 0;
    this.names = ['You', 'Opponent'];
    this.points = 11;
    this.score = [0, 0];
    this.server = 0;
    this.serveSeq = 0;
    this.serveSince = 0;

    this.ball = makeBall();
    this.live = false; // is the ball flying?
    this.owner = null; // 'me' | 'opp': who hit it last
    this.shot = 0; // number of the shot in flight
    this.judge = null; // judges shots flying towards me
    this.reported = false;
    this.lastDist = Infinity; // paddle-to-ball distance on the previous step
    this.timeScale = 1;
    this.acc = 0;
    this.events = [];
    this.off = { x: 0, y: 0, z: 0 }; // drawn position minus simulated position
    this.shown = { x: 0, y: 0, z: 0, visible: false };

    this.pad = { x: 0, y: 0.25, vx: 0, vy: 0 };
    this.prev = { x: 0, y: 0.25 };
    this.history = [];
    this.opp = { x: 0, y: 0.25, tx: 0, ty: 0.25 };
    this.swingMe = 0;
    this.swingOpp = 0;
    this.padOpacity = 0.8;

    this.rally = 0; // hits in the current point, the serve included
    this.longest = 0; // longest rally of the match
    this.startedAt = 0;

    this.last = performance.now();
    this.lastPadSent = 0;
    this.sentPad = { x: NaN, y: NaN };

    input.onPress = () => this.tryServe();
  }

  get oppName() {
    return this.names[1 - this.me];
  }

  // ---- match events (from the link) ----

  /** A match starts, or (resumed) carries on after this player reconnected. */
  begin(link, msg, resumed = false) {
    // A reloaded page has lost the match's statistics along with everything else.
    if (!resumed || this.mode === 'idle') {
      this.longest = 0;
      this.startedAt = performance.now();
    }
    this.link = link;
    this.me = msg.you;
    this.names = msg.names;
    this.points = msg.points;
    this.score = msg.score.slice();
    this.server = msg.server;
    this.mode = 'ready';
    this.live = false;
    this.judge = null;
    this.timeScale = 1;
    this.rally = 0;
    this.opp.tx = 0;
    this.opp.ty = 0.25;
    this.ui.score(this.score, this.server, this.me, this.names);
    this.ui.rally(0);
    if (resumed) this.ui.banner('Back in play', 'Replaying the point', 'info');
    else this.ui.banner('Get ready', `First to ${this.points}`, 'info');
    this.ui.hint('');
  }

  stop() {
    this.link = null;
    this.mode = 'idle';
    this.live = false;
    this.judge = null;
    this.rally = 0;
    this.ui.rally(0);
    this.ui.hint('');
  }

  /**
   * The match is on hold because a connection dropped. The point in progress
   * is abandoned; the server has it served again when both players are back.
   */
  interrupt() {
    if (this.mode === 'idle' || this.mode === 'over') return;
    this.mode = 'pause';
    this.live = false;
    this.judge = null;
    this.reported = true;
    this.timeScale = 1;
    this.rally = 0;
    this.ui.rally(0);
    this.ui.hint('');
  }

  onServe(msg) {
    this.mode = 'serve';
    this.server = msg.server;
    this.serveSeq = msg.seq;
    this.serveSince = performance.now();
    this.live = false;
    this.judge = null;
    this.rally = 0;
    this.off.x = this.off.y = this.off.z = 0;
    this.scene.cutTrail();
    this.ui.rally(0);
    this.ui.score(this.score, this.server, this.me, this.names);
    this.ui.hint(this.server === this.me ? 'Click or tap to serve' : `${this.oppName} is serving`);
  }

  /** The opponent struck the ball. Coordinates arrive in their frame. */
  onHit(msg) {
    if (this.mode !== 'serve' && this.mode !== 'rally') return;
    const m = mirror({
      x: msg.p[0],
      y: msg.p[1],
      z: msg.p[2],
      vx: msg.v[0],
      vy: msg.v[1],
      vz: msg.v[2],
    });
    // Keep drawing from where the ball was on screen and ease onto the real path.
    const off = this.off;
    if (this.shown.visible) {
      off.x = this.shown.x - m.x;
      off.y = this.shown.y - m.y;
      off.z = this.shown.z - m.z;
      if (Math.hypot(off.x, off.y, off.z) > 0.9) off.x = off.y = off.z = 0;
    }
    Object.assign(this.ball, m);
    this.owner = 'opp';
    this.judge = new Judge(1, !!msg.serve);
    this.reported = false;
    this.lastDist = Infinity;
    this.shot = msg.seq;
    this.mode = 'rally';
    this.live = true;
    this.acc = 0;
    this.countHit();
    this.swingOpp = 1;
    this.sound.paddle(0.4);
    this.scene.hitFlash(m.x, m.y, m.z, 0.4);
    this.ui.hint('');
  }

  onPad(msg) {
    this.opp.tx = -msg.x;
    this.opp.ty = msg.y;
  }

  onPoint(msg) {
    const won = msg.winner === this.me;
    this.score = msg.score.slice();
    this.server = msg.server;
    this.mode = msg.over ? 'over' : 'pause';
    this.judge = null;
    this.reported = true;
    this.timeScale = 1;
    this.rally = 0;
    this.ui.rally(0);
    this.ui.score(this.score, msg.over ? -1 : this.server, this.me, this.names);
    this.ui.hint('');

    const title = (won ? WON_TEXT : LOST_TEXT)[msg.o] ?? (won ? 'Point!' : 'Point lost');
    let sub = won ? 'Your point' : `Point to ${this.oppName}`;
    const [mine, theirs] = [this.score[this.me], this.score[1 - this.me]];
    if (!msg.over && Math.max(mine, theirs) >= this.points - 1) {
      sub += mine === theirs ? ' · Deuce' : ' · Game point';
    }
    this.ui.banner(title, sub, won ? 'good' : 'bad');
    if (msg.over) {
      if (won) this.sound.gameWon();
      else this.sound.gameLost();
      this.ui.gameOver(won, this.score, this.me, this.names, {
        longest: this.longest,
        seconds: Math.round((performance.now() - this.startedAt) / 1000),
      });
    } else if (won) {
      this.sound.pointWon();
    } else {
      this.sound.pointLost();
    }
  }

  // ---- my actions ----

  tryServe() {
    if (this.mode !== 'serve' || this.server !== this.me || !this.link) return;
    if (performance.now() - this.serveSince < SERVE_GRACE_MS) return;
    const b = this.ball;
    b.x = clamp(this.pad.x, -SERVE.X_MAX, SERVE.X_MAX);
    b.y = SERVE.Y;
    b.z = SERVE.Z;
    const v = serveShot(b, this.pad);
    this.shot = this.serveSeq;
    this.launch(v, true);
  }

  strike(px, py) {
    const v = swingShot(this.ball, { x: px, y: py, vx: this.pad.vx, vy: this.pad.vy });
    this.shot += 1;
    this.launch(v, false);
  }

  // Send the ball on its way and tell the opponent.
  launch(v, serve) {
    const b = this.ball;
    b.vx = v.vx;
    b.vy = v.vy;
    b.vz = v.vz;
    this.owner = 'me';
    this.judge = null;
    this.mode = 'rally';
    this.live = true;
    this.acc = 0;
    this.countHit();
    this.off.x = this.off.y = this.off.z = 0;
    this.link.sendHit({
      seq: this.shot,
      p: [b.x, b.y, b.z],
      v: [b.vx, b.vy, b.vz],
      serve: serve ? 1 : 0,
    });
    // Lag compensation: the reply cannot reach us sooner than one round trip
    // after the ball gets there, so fly our copy that much slower.
    const flight = predictShot(b, -1, serve).t;
    this.timeScale = flight / (flight + clamp(this.link.delay || 0, 0, MAX_LAG));
    this.swingMe = 1;
    this.sound.paddle(v.clean ? v.power : v.power * 0.5);
    this.scene.hitFlash(b.x, b.y, b.z, v.power);
    this.ui.hint('');
  }

  // Shot numbers run on from the serve, so they give the length of the rally.
  countHit() {
    this.rally = Math.max(1, this.shot - this.serveSeq + 1);
    this.longest = Math.max(this.longest, this.rally);
    this.ui.rally(this.rally);
  }

  // ---- per frame ----

  frame(now) {
    const dt = clamp((now - this.last) / 1000, 0, 0.25);
    this.last = now;

    this.updatePaddle(now / 1000);
    this.link?.update?.(dt);
    const k = 1 - Math.exp(-dt * 22);
    this.opp.x += (this.opp.tx - this.opp.x) * k;
    this.opp.y += (this.opp.ty - this.opp.y) * k;

    if (this.mode === 'serve' && this.server === this.me && now - this.serveSince > SERVE.AUTO_MS) {
      this.tryServe();
    }
    if (this.live) this.simulate(dt);
    this.draw(dt, now);
    this.sendPad(now);
  }

  updatePaddle(t) {
    const pad = this.pad;
    this.prev.x = pad.x;
    this.prev.y = pad.y;
    const hit = this.input.seen ? this.scene.pointerToPlane(this.input.x, this.input.y) : null;
    if (hit) {
      pad.x = clamp(hit.x, -PADDLE.X_MAX, PADDLE.X_MAX);
      pad.y = clamp(hit.y, PADDLE.Y_MIN, PADDLE.Y_MAX);
    }
    // Velocity over the last few frames, so one jittery frame cannot make a swing.
    const h = this.history;
    h.push({ t, x: pad.x, y: pad.y });
    while (h.length > 2 && t - h[0].t > 0.2) h.shift();
    let ref = h[0];
    for (const s of h) {
      if (t - s.t <= VEL_WINDOW) break;
      ref = s;
    }
    const span = t - ref.t;
    if (span > 0.008) {
      pad.vx = (pad.x - ref.x) / span;
      pad.vy = (pad.y - ref.y) / span;
    } else {
      pad.vx = pad.vy = 0;
    }
  }

  simulate(dt) {
    this.acc += dt * (this.owner === 'me' ? this.timeScale : 1);
    const steps = Math.floor(this.acc / PHYS.DT);
    let i = 0;
    // A strike resets the accumulator, which ends the loop for this frame.
    while (this.acc >= PHYS.DT) {
      this.acc -= PHYS.DT;
      i += 1;
      this.substep(Math.min(1, i / steps));
    }
  }

  substep(frac) {
    const b = this.ball;
    const ev = this.events;
    ev.length = 0;
    stepBall(b, PHYS.DT, ev);
    for (const e of ev) {
      if (e.type === 'table') {
        this.sound.table(e.speed);
        this.scene.bounceMark(e.x, e.z, true);
      } else if (e.type === 'net') {
        this.sound.net();
      } else {
        this.sound.floor();
      }
    }

    // Only a ball flying towards me is mine to judge and to hit.
    if (this.mode !== 'rally' || this.owner !== 'opp' || this.reported) return;
    const outcome = this.judge.feed(ev, b);
    if (outcome) {
      this.reported = true;
      this.link.sendResult(this.shot, outcome);
      return;
    }
    const dz = b.z - PADDLE.PLANE_Z;
    if (!this.judge.bounced || dz < -PADDLE.REACH_FRONT) {
      this.lastDist = Infinity;
      return;
    }
    // Where the paddle was at this instant within the frame.
    const px = lerp(this.prev.x, this.pad.x, frac);
    const py = lerp(this.prev.y, this.pad.y, frac);
    const dist = Math.hypot(b.x - px, b.y - py);
    // Contact counts at the closest the paddle gets, not at first touch:
    // otherwise swinging through the ball would always catch it on the rim.
    // So a touch on the rim waits while the paddle is still closing in.
    const closing = dist < this.lastDist;
    const lastChance = dz + b.vz * PHYS.DT > PADDLE.REACH_BACK;
    this.lastDist = dist;
    if (dist <= PADDLE.HIT_R && (dist <= PADDLE.HIT_R * PADDLE.CLEAN || !closing || lastChance)) {
      this.strike(px, py);
    }
  }

  draw(dt, now) {
    this.swingMe = Math.max(0, this.swingMe - dt / SWING_TIME);
    this.swingOpp = Math.max(0, this.swingOpp - dt / SWING_TIME);
    const shown = this.shown;
    if (this.live) {
      const fade = Math.exp(-dt * 16);
      this.off.x *= fade;
      this.off.y *= fade;
      this.off.z *= fade;
      shown.x = this.ball.x + this.off.x;
      shown.y = this.ball.y + this.off.y;
      shown.z = this.ball.z + this.off.z;
      shown.visible = true;
    } else if (this.mode === 'serve') {
      // The ball waits in front of whoever is serving, following their paddle.
      const mine = this.server === this.me;
      shown.x = clamp(mine ? this.pad.x : this.opp.x, -SERVE.X_MAX, SERVE.X_MAX);
      shown.y = SERVE.Y + Math.sin(now / 260) * 0.012;
      shown.z = mine ? SERVE.Z : -SERVE.Z;
      shown.visible = true;
    } else {
      shown.visible = false;
    }
    this.scene.setBall(shown.x, shown.y, shown.z, shown.visible);

    // Fade my paddle as the ball comes close so it never hides the ball.
    const near = shown.visible ? clamp((shown.z - 0.4) / 0.7, 0, 1) : 0;
    this.padOpacity += (lerp(0.8, 0.42, near) - this.padOpacity) * (1 - Math.exp(-dt * 14));
    this.scene.setPaddle(this.scene.me, this.pad.x, this.pad.y, this.swingMe, this.padOpacity);
    this.scene.setPaddle(this.scene.opp, this.opp.x, this.opp.y, this.swingOpp);
    this.scene.render(dt);
  }

  sendPad(now) {
    if (!this.link || this.mode === 'idle' || now - this.lastPadSent < PAD_SEND_MS) return;
    const { x, y } = this.pad;
    if (Math.abs(x - this.sentPad.x) < 0.002 && Math.abs(y - this.sentPad.y) < 0.002) return;
    this.lastPadSent = now;
    this.sentPad.x = x;
    this.sentPad.y = y;
    this.link.sendPad(x, y);
  }
}
