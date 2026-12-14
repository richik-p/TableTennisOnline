// Ball flight, shot solving and shot judging. Pure functions and plain objects,
// so the same code runs in the browser and under Node.

import { TABLE, NET, BALL_R as R, PHYS, PADDLE, SWING, SERVE } from './constants.js';

const { G, DT, E_TABLE, F_TABLE, E_FLOOR, F_FLOOR } = PHYS;

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;

export function makeBall() {
  return { x: 0, y: R, z: 0, vx: 0, vy: 0, vz: 0 };
}

/** Copy of a ball (or hit) as seen from the other end of the table. */
export function mirror(b) {
  return { x: -b.x, y: b.y, z: -b.z, vx: -b.vx, vy: b.vy, vz: -b.vz };
}

/**
 * Advance the ball by dt. Collisions with the net, table and floor are
 * resolved here and reported by pushing onto `events`:
 *   { type: 'table', side: 1 | -1, x, z, speed }
 *   { type: 'net', x, y }
 *   { type: 'floor', x, z, speed }
 */
export function stepBall(b, dt, events) {
  const px = b.x;
  const py = b.y;
  const pz = b.z;

  // Exact for constant acceleration.
  b.x += b.vx * dt;
  b.z += b.vz * dt;
  b.y += b.vy * dt - 0.5 * G * dt * dt;
  b.vy -= G * dt;

  // Net: a thin wall on the plane z = 0.
  if (pz !== b.z && pz > 0 !== b.z > 0) {
    const u = pz / (pz - b.z);
    const yc = py + (b.y - py) * u;
    const xc = px + (b.x - px) * u;
    if (yc < NET.H + R * 0.6 && yc > -R && Math.abs(xc) <= TABLE.HW + NET.OVERHANG) {
      b.x = xc;
      b.z = (pz > 0 ? 1 : -1) * R * 0.6; // stays on the side it came from
      b.vz = -b.vz * 0.12;
      b.vx *= 0.35;
      if (b.vy > 0) b.vy *= 0.3;
      events.push({ type: 'net', x: xc, y: yc });
    }
  }

  // Table: only when coming down through the surface from above.
  if (
    py >= R &&
    b.y < R &&
    Math.abs(b.x) <= TABLE.HW + R * 0.5 &&
    Math.abs(b.z) <= TABLE.HL + R * 0.5
  ) {
    const speed = -b.vy;
    b.y = R + (R - b.y) * E_TABLE;
    b.vy = speed * E_TABLE;
    b.vx *= F_TABLE;
    b.vz *= F_TABLE;
    if (speed < 0.35) {
      // Too slow to bounce: settle and roll to a stop.
      b.y = R;
      b.vy = 0;
    } else {
      events.push({ type: 'table', side: b.z >= 0 ? 1 : -1, x: b.x, z: b.z, speed });
    }
  }

  // Floor.
  const fy = R - TABLE.H;
  if (b.y < fy && b.vy < 0) {
    const speed = -b.vy;
    b.y = fy + (fy - b.y) * E_FLOOR;
    b.vy = speed * E_FLOOR;
    b.vx *= F_FLOOR;
    b.vz *= F_FLOOR;
    if (speed < 0.5) {
      b.y = fy;
      b.vy = 0;
    } else {
      events.push({ type: 'floor', x: b.x, z: b.z, speed });
    }
  }
}

/** Velocity that takes the ball from p to a bounce at (tx, tz) after T seconds. */
export function launch(p, tx, tz, T) {
  return {
    vx: (tx - p.x) / T,
    vy: (R - p.y) / T + 0.5 * G * T,
    vz: (tz - p.z) / T,
  };
}

/**
 * Shortest flight time from p (at z > 0) to a bounce at tz (< 0) that still
 * passes the net with `margin` to spare. 0 if any flight time clears it.
 */
export function minFlightTime(p, tz, margin) {
  const s = p.z / (p.z - tz); // fraction of the flight spent before the net
  const need = NET.H + R + margin - p.y * (1 - s) - R * s;
  if (need <= 0) return 0;
  return Math.sqrt((2 * need) / (G * s * (1 - s)));
}

/** How far above the net tape (ball surface to tape) a launched ball passes. */
export function netClearance(p, v) {
  if (v.vz >= 0) return -Infinity;
  const t = -p.z / v.vz;
  return p.y + v.vy * t - 0.5 * G * t * t - NET.H - R;
}

// 0 inside the clean zone, rising to ±1 at the edge of the hit radius.
function edgeAmount(offset) {
  const a = Math.abs(offset);
  if (a <= PADDLE.CLEAN) return 0;
  return Math.sign(offset) * Math.min(1, (a - PADDLE.CLEAN) / (1 - PADDLE.CLEAN));
}

/**
 * Turn a swing into a rally shot. Everything is in the hitter's own frame
 * (hitter at +z, aiming at -z).
 *   ball: { x, y, z } at contact
 *   pad:  { x, y, vx, vy } paddle centre and velocity on its plane
 * Returns { vx, vy, vz, power, clean }.
 */
export function swingShot(ball, pad) {
  const ex = edgeAmount((ball.x - pad.x) / PADDLE.HIT_R);
  const ey = edgeAmount((ball.y - pad.y) / PADDLE.HIT_R);

  const power = clamp(SWING.BASE_POWER + pad.vy / SWING.V_FULL, 0.06, SWING.MAX_POWER);
  const p1 = Math.min(power, 1);

  let depth = lerp(SWING.DEPTH_MIN, SWING.DEPTH_MAX, p1) + Math.max(0, power - 1) * SWING.OVERHIT;
  // Moving sideways to reach a ball must not throw it off the table, so a
  // clean hit is always aimed inside the side lines.
  let tx = clamp(ball.x * SWING.POS_AIM + pad.vx * SWING.AIM, -SWING.AIM_MAX, SWING.AIM_MAX);
  // The receiver's paddle cannot leave its plane, so also keep the angle
  // shallow enough that the ball is still within reach when it gets there.
  const run = (PADDLE.PLANE_Z - depth) / (ball.z + depth); // travel after the bounce / before it
  tx = clamp(
    tx,
    (-SWING.REACH_X + ball.x * run) / (1 + run),
    (SWING.REACH_X + ball.x * run) / (1 + run),
  );
  let T = lerp(SWING.T_SLOW, SWING.T_FAST, p1);

  // Mishits: off a side edge sprays wide, off the top flies long,
  // off the bottom comes up short.
  tx += ex * 0.5;
  depth += ey > 0 ? ey * 0.5 : ey;

  let v;
  if (depth < 0.25) {
    // Never makes it over: a flat dribble into the net.
    v = launch(ball, tx * 0.5, 0.12, 0.55);
  } else {
    T = Math.max(T, minFlightTime(ball, -depth, SWING.NET_MARGIN));
    v = launch(ball, tx, -depth, T);
  }
  v.power = power;
  v.clean = ex === 0 && ey === 0;
  return v;
}

/**
 * Turn a serve into a launch velocity: one bounce on the server's side at
 * SERVE.BOUNCE_Z, then over the net to land `depth` past it. Closed form.
 */
export function serveShot(ball, pad) {
  const power = clamp(0.45 + pad.vy / SWING.V_FULL, 0, 1);
  const depth = lerp(SERVE.DEPTH_MIN, SERVE.DEPTH_MAX, power);
  const tx = clamp(ball.x * 0.4 + pad.vx * SWING.AIM * 0.6, -SERVE.X_MAX, SERVE.X_MAX);

  const z1 = SERVE.BOUNCE_Z;
  // k is (time of first arc) / (time of second arc); it follows from the
  // horizontal speed being the same before the bounce and F_TABLE after it.
  const k = (F_TABLE * (ball.z - z1)) / (z1 + depth);
  const T2 = Math.sqrt((2 * (ball.y - R)) / (G * k * (1 / E_TABLE - k)));
  const T1 = k * T2;
  const vyBeforeBounce = -(0.5 * G * T2) / E_TABLE;

  return {
    vx: (tx - ball.x) / (T1 + F_TABLE * T2),
    vy: vyBeforeBounce + G * T1,
    vz: -(ball.z - z1) / T1,
    power,
    clean: true,
  };
}

/**
 * Decides how one shot ends. `receiver` is the side (+1 or -1) the ball was
 * hit towards. Feed it every step's events and the ball; it returns null
 * while the shot is live and an outcome string once it is over:
 *   hitter's fault:   'net' | 'out' | 'own' | 'serve'
 *   receiver's fault: 'miss' | 'double'
 */
export class Judge {
  constructor(receiver, serve) {
    this.r = receiver;
    this.serve = !!serve;
    this.ownBounce = false; // a serve's bounce on the server's side
    this.bounced = false; // legal bounce on the receiver's side
    this.outcome = null;
  }

  end(outcome) {
    this.outcome = outcome;
    return outcome;
  }

  feed(events, b) {
    if (this.outcome) return this.outcome;

    for (const e of events) {
      if (e.type === 'net') return this.end(this.bounced ? 'miss' : 'net');
      if (e.type === 'floor') return this.end(this.bounced ? 'miss' : 'out');
      if (e.type === 'table') {
        if (e.side === this.r) {
          if (this.serve && !this.ownBounce) return this.end('serve');
          if (this.bounced) return this.end('double');
          this.bounced = true;
        } else {
          if (this.bounced) return this.end('miss');
          if (this.serve && !this.ownBounce) this.ownBounce = true;
          else return this.end('own');
        }
      }
    }

    const zr = b.z * this.r;
    if (!this.bounced) {
      // Past the end line, or falling below the surface: it can no longer land.
      if (zr > TABLE.HL + R * 2 || (b.y < -0.02 && b.vy < 0)) return this.end('out');
    } else if (
      zr > PADDLE.PLANE_Z + PADDLE.SLAB + 0.01 ||
      b.y < PADDLE.Y_MIN - 0.1 ||
      Math.abs(b.x) > PADDLE.X_MAX + PADDLE.HIT_R
    ) {
      return this.end('miss'); // got past the receiver
    }
    return null;
  }
}

/**
 * Fly a shot to its end without a receiver. Returns
 *   { outcome, t, x, y, z, bounceT }
 * where outcome is a Judge outcome, or 'reach' if the ball bounces legally
 * and arrives at the receiver's paddle plane (then x, y are where, t is when).
 */
export function predictShot(b0, receiver, serve, maxT = 6) {
  const b = { x: b0.x, y: b0.y, z: b0.z, vx: b0.vx, vy: b0.vy, vz: b0.vz };
  const judge = new Judge(receiver, serve);
  const events = [];
  let bounceT = -1;
  for (let t = DT; t < maxT; t += DT) {
    events.length = 0;
    stepBall(b, DT, events);
    const outcome = judge.feed(events, b);
    if (judge.bounced && bounceT < 0) bounceT = t;
    if (outcome) return { outcome, t, x: b.x, y: b.y, z: b.z, bounceT };
    if (judge.bounced && b.z * receiver >= PADDLE.PLANE_Z) {
      return { outcome: 'reach', t, x: b.x, y: b.y, z: b.z, bounceT };
    }
  }
  return { outcome: 'out', t: maxT, x: b.x, y: b.y, z: b.z, bounceT };
}
