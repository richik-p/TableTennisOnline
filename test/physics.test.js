import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TABLE, NET, BALL_R, PHYS, PADDLE, SERVE, SWING } from '../shared/constants.js';
import {
  stepBall, launch, minFlightTime, netClearance, swingShot, serveShot,
  Judge, predictShot, mirror,
} from '../shared/physics.js';

// Fly a ball until its first table bounce (or 5 s); returns the event.
function firstBounce(b0) {
  const b = { ...b0 };
  const ev = [];
  for (let t = 0; t < 5; t += PHYS.DT) {
    stepBall(b, PHYS.DT, ev);
    const hit = ev.find((e) => e.type === 'table' || e.type === 'net' || e.type === 'floor');
    if (hit) return { ...hit, t };
  }
  return null;
}

const contact = (x = 0, y = 0.22) => ({ x, y, z: PADDLE.PLANE_Z });
const still = (ball) => ({ x: ball.x, y: ball.y, vx: 0, vy: 0 });

test('launch lands on the requested spot at the requested time', () => {
  const p = contact(0.3, 0.25);
  const v = launch(p, -0.4, -0.9, 0.7);
  const hit = firstBounce({ ...p, ...v });
  assert.equal(hit.type, 'table');
  assert.equal(hit.side, -1);
  assert.ok(Math.abs(hit.x - -0.4) < 0.02, `x ${hit.x}`);
  assert.ok(Math.abs(hit.z - -0.9) < 0.03, `z ${hit.z}`);
  assert.ok(Math.abs(hit.t - 0.7) < 0.02, `t ${hit.t}`);
});

test('minFlightTime is the boundary between clearing and clipping the net', () => {
  const p = contact(0, 0.08);
  const T = minFlightTime(p, -0.8, 0.03);
  assert.ok(T > 0.3 && T < 0.8, `T ${T}`);
  assert.ok(Math.abs(netClearance(p, launch(p, 0, -0.8, T)) - 0.03) < 1e-9);
  assert.ok(netClearance(p, launch(p, 0, -0.8, T * 0.8)) < 0);
});

test('a clean swing always lands on the far side, whatever the height or power', () => {
  for (const y of [-0.1, 0.02, 0.1, 0.25, 0.45, 0.7]) {
    for (const x of [-0.9, -0.4, 0, 0.5, 1.0]) {
      for (const vy of [-3, -0.5, 0, 0.8, 1.6, SWING.V_FULL * 0.7]) {
        for (const vx of [-5, -1, 0, 2, 5]) {
          const ball = contact(x, y);
          const v = swingShot(ball, { ...still(ball), vx, vy });
          assert.ok(v.clean);
          const res = predictShot({ ...ball, ...v }, -1, false);
          assert.equal(res.outcome, 'reach', `y=${y} x=${x} vy=${vy} vx=${vx} -> ${res.outcome}`);
          // ... and arrives where the receiver's paddle can get to it.
          assert.ok(Math.abs(res.x) <= SWING.REACH_X + 0.02, `x at plane ${res.x}`);
          assert.ok(res.y >= PADDLE.Y_MIN && res.y <= PADDLE.Y_MAX + PADDLE.HIT_R * 0.5, `y at plane ${res.y}`);
        }
      }
    }
  }
});

test('harder swings are faster and deeper', () => {
  const ball = contact();
  const soft = swingShot(ball, { ...still(ball), vy: 0 });
  const hard = swingShot(ball, { ...still(ball), vy: 1.5 });
  const a = firstBounce({ ...ball, ...soft });
  const b = firstBounce({ ...ball, ...hard });
  assert.ok(b.t < a.t);
  assert.ok(b.z < a.z, 'deeper means further past the net');
});

test('sideways swing aims the shot', () => {
  const ball = contact();
  const left = firstBounce({ ...ball, ...swingShot(ball, { ...still(ball), vx: -1 }) });
  const right = firstBounce({ ...ball, ...swingShot(ball, { ...still(ball), vx: 1 }) });
  assert.ok(left.x < -0.2 && right.x > 0.2);
  assert.ok(Math.abs(left.x) <= SWING.AIM_MAX + 0.02);
});

test('swinging far too hard goes long', () => {
  const ball = contact();
  const long = predictShot({ ...ball, ...swingShot(ball, { ...still(ball), vy: 6 }) }, -1, false);
  assert.equal(long.outcome, 'out');
  assert.ok(-long.z > TABLE.HL);
});

test('mishits: bottom edge goes into the net, top edge long, side edge wide', () => {
  const ball = contact(0, 0.2);
  const edge = PADDLE.HIT_R * 0.98;
  const bottom = swingShot(ball, { x: 0, y: 0.2 + edge, vx: 0, vy: 0 });
  assert.equal(bottom.clean, false);
  assert.ok(['net', 'own'].includes(predictShot({ ...ball, ...bottom }, -1, false).outcome));
  const top = swingShot(ball, { x: 0, y: 0.2 - edge, vx: 0, vy: SWING.V_FULL * 0.7 });
  assert.equal(predictShot({ ...ball, ...top }, -1, false).outcome, 'out');
  const side = swingShot(ball, { x: -edge, y: 0.2, vx: 1.2, vy: 0 });
  assert.equal(predictShot({ ...ball, ...side }, -1, false).outcome, 'out');
});

test('serve bounces on the server side, clears the net, and reaches the receiver', () => {
  for (const x of [-SERVE.X_MAX, 0, SERVE.X_MAX]) {
    for (const vy of [-2, 0, 1, 3]) {
      for (const vx of [-2, 0, 2]) {
        const ball = { x, y: SERVE.Y, z: SERVE.Z };
        const v = serveShot(ball, { x, y: 0.2, vx, vy });
        const b = { ...ball, ...v };
        const ev = [];
        const bounces = [];
        for (let t = 0; t < 3 && bounces.length < 2; t += PHYS.DT) {
          ev.length = 0;
          stepBall(b, PHYS.DT, ev);
          for (const e of ev) {
            assert.notEqual(e.type, 'net');
            if (e.type === 'table') bounces.push(e);
          }
        }
        assert.equal(bounces[0].side, 1);
        assert.ok(Math.abs(bounces[0].z - SERVE.BOUNCE_Z) < 0.03, `first bounce z ${bounces[0].z}`);
        assert.equal(bounces[1].side, -1);
        assert.ok(-bounces[1].z >= SERVE.DEPTH_MIN - 0.05 && -bounces[1].z <= SERVE.DEPTH_MAX + 0.05);
        assert.ok(Math.abs(bounces[1].x) <= SERVE.X_MAX + 0.03);
        const res = predictShot({ ...ball, ...v }, -1, true);
        assert.equal(res.outcome, 'reach');
        assert.ok(res.y > 0.05 && res.y < PADDLE.Y_MAX, `arrival height ${res.y}`);
      }
    }
  }
});

test('Judge: net, out, own side, serve fault, double bounce, miss', () => {
  const p = contact(0, 0.2);
  // Flat and slow: into the net.
  assert.equal(predictShot({ ...p, vx: 0, vy: 0, vz: -6 }, -1, false).outcome, 'net');
  // Far too long.
  assert.equal(predictShot({ ...p, ...launch(p, 0, -1.8, 0.7) }, -1, false).outcome, 'out');
  // Wide.
  assert.equal(predictShot({ ...p, ...launch(p, 1.0, -0.8, 0.7) }, -1, false).outcome, 'out');
  // Lands on the hitter's own side in a rally.
  assert.equal(predictShot({ ...p, ...launch(p, 0, 0.5, 0.5) }, -1, false).outcome, 'own');
  // A serve hit straight over without bouncing on the server's side.
  assert.equal(predictShot({ ...p, ...launch(p, 0, -0.8, 0.7) }, -1, true).outcome, 'serve');
  // A ball dropping almost straight down comes down on the table a second time.
  assert.equal(predictShot({ x: 0, y: 0.3, z: -0.3, vx: 0, vy: 0, vz: -0.3 }, -1, false).outcome, 'double');
  // A legal ball that nobody hits is a miss once it passes the paddle zone.
  const legal = { ...p, ...launch(p, 0, -0.9, 0.7) };
  const judge = new Judge(-1, false);
  const b = { ...legal };
  const ev = [];
  let out = null;
  for (let t = 0; t < 4 && !out; t += PHYS.DT) {
    ev.length = 0;
    stepBall(b, PHYS.DT, ev);
    out = judge.feed(ev, b);
  }
  assert.equal(out, 'miss');
  assert.ok(-b.z > PADDLE.PLANE_Z + PADDLE.REACH_BACK);
});

test('a ball dug out from below table level is not called out at once', () => {
  const p = contact(0, -0.08);
  const v = swingShot(p, still(p));
  assert.equal(predictShot({ ...p, ...v }, -1, false).outcome, 'reach');
});

test('mirror flips x and z and is its own inverse', () => {
  const b = { x: 0.3, y: 0.2, z: 1.4, vx: 1, vy: 2, vz: -3 };
  assert.deepEqual(mirror(mirror(b)), b);
  assert.deepEqual(mirror(b), { x: -0.3, y: 0.2, z: -1.4, vx: -1, vy: 2, vz: 3 });
  // A shot predicted from either end behaves the same.
  const v = launch(b, 0.2, -0.9, 0.7);
  const near = predictShot({ ...b, ...v }, -1, false);
  const far = predictShot(mirror({ ...b, ...v }), 1, false);
  assert.equal(near.outcome, far.outcome);
  assert.ok(Math.abs(near.x + far.x) < 1e-9 && Math.abs(near.t - far.t) < 1e-9);
});

test('rally shots arrive at the far paddle plane at a playable height and time', () => {
  // Print-free sanity envelope over typical swings: used for tuning.
  for (const vy of [0, 0.8, 1.6, 2.4]) {
    const ball = contact(0, 0.2);
    const v = swingShot(ball, { ...still(ball), vy });
    const res = predictShot({ ...ball, ...v }, -1, false);
    assert.equal(res.outcome, 'reach');
    assert.ok(res.t > 0.5 && res.t < 1.6, `t ${res.t}`);
    assert.ok(res.y > 0.03 && res.y < PADDLE.Y_MAX, `y ${res.y} at vy ${vy}`);
    assert.ok(NET.H < 0.2 && TABLE.HL > 1 && BALL_R > 0);
  }
});
