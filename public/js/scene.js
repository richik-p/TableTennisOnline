// Everything drawn in 3D: the hall, the table, both paddles, the players, the
// ball and small effects. The picture is drawn at a low resolution and scaled
// up with ordered dithering and scanlines, for the look of an old console
// game ("retro"), or at full resolution ("sharp"). Holds no game state:
// game.js says where things are each frame.

import * as THREE from 'three';
import { TABLE, NET, BALL_R, PADDLE } from '../shared/constants.js';

const SCREEN_KEY = 'tt.screen'; // 'retro' | 'sharp'
const FLOOR = -TABLE.H;
const BALL_DRAW = 1.25; // drawn a little larger than it is, so it reads at low resolution
const RETRO_ROWS = 330; // about this many pixels across the shorter side of the screen

const C = {
  hall: 0x0d1024,
  court: '#7b3226',
  outer: '#22262f',
  wall: '#1b1f33',
  table: '#1c4d98',
  tableEdge: 0x163d7a,
  line: '#f3efe6',
  metal: 0x30343e,
  barrier: '#13205a',
  gold: '#ffd23f',
  wood: 0xc68e57,
  red: 0xd92c26,
  black: 0x18191d,
  ball: 0xfbf7ee,
  skin: 0xd9a072,
  shorts: 0x1a1d2b,
  shoe: 0xeceef2,
};
const SHIRT = { me: 0xd8342c, opp: 0x2b6fdc };
const CROWD = ['#d8342c', '#2b6fdc', '#ffd23f', '#f3efe6', '#3fae5a', '#8e44ad', '#ff8a3d', '#22252e', '#9aa3b5'];
const SKINS = ['#e8b48a', '#d9a072', '#b97a4f', '#8a5733', '#f1c9a5'];

const UP = new THREE.Vector3(0, 1, 0);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);

// Critically damped spring, solved exactly so any frame time is stable.
function spring(pos, vel, target, omega, dt) {
  const x = pos - target;
  const e = Math.exp(-omega * dt);
  const k = (vel + omega * x) * dt;
  return [target + (x + k) * e, (vel - omega * k) * e];
}

// Small seeded random generator, so textures come out the same every time.
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A texture drawn on a canvas, with hard pixels up close. redraw() repaints it. */
function pixelTexture(w, h, draw, { repeat = null, mips = true } = {}) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  draw(g, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = mips ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
  tex.generateMipmaps = mips;
  tex.anisotropy = 4;
  if (repeat) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat[0], repeat[1]);
  }
  tex.redraw = () => {
    g.clearRect(0, 0, w, h);
    draw(g, w, h);
    tex.needsUpdate = true;
  };
  return tex;
}

// Fill with a base colour and fine speckle, like a rubber floor or concrete.
function speckle(g, w, h, base, amount, seed) {
  const r = rng(seed);
  g.fillStyle = base;
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < w * h * 0.35; i++) {
    const v = r();
    g.fillStyle = v < 0.5 ? `rgba(0,0,0,${amount * (1 - v * 2)})` : `rgba(255,255,255,${amount * (v * 2 - 1) * 0.6})`;
    g.fillRect(Math.floor(r() * w), Math.floor(r() * h), 1, 1);
  }
}

const PIXEL_FONT = '"Press Start 2P", ui-monospace, monospace';

function signText(g, text, x, y, size, color, align = 'center') {
  g.font = `${size}px ${PIXEL_FONT}`;
  g.textAlign = align;
  g.textBaseline = 'middle';
  g.fillStyle = 'rgba(0,0,0,0.55)';
  g.fillText(text, x + 1, y + 1);
  g.fillStyle = color;
  g.fillText(text, x, y);
}

const lambert = (opts) => new THREE.MeshLambertMaterial(opts);

export class Scene3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.BasicShadowMap; // hard pixel shadows
    this.renderer.setClearColor(C.hall, 1);
    this.retro = localStorage.getItem(SCREEN_KEY) !== 'sharp';

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(C.hall, 11, 34);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 80); // fitted; input is read through it
    this.view = new THREE.PerspectiveCamera(40, 1, 0.1, 80); // what is drawn: drifts, shakes, tours
    this.baseTarget = new THREE.Vector3();

    this.fx = []; // live effects: { mesh, age, life, update }
    this.sparks = [];
    this.trail = [];
    this.tmp = new THREE.Vector3();
    this.size = new THREE.Vector2();
    this.v = Array.from({ length: 8 }, () => new THREE.Vector3());
    this.m4 = new THREE.Matrix4();
    this.qa = new THREE.Quaternion();
    this.qb = new THREE.Quaternion();
    this.pa = new THREE.Vector3();
    this.pb = new THREE.Vector3();

    this.focusX = 0; // the local paddle's x, for the camera drift
    this.drift = 0;
    this.shake = 0;
    this.shakeT = 0;
    this.attract = true; // touring the hall behind the menus
    this.blend = 1;
    this.orbit = 0;
    this.cheering = 0;
    this.crowdClock = 0;
    this.score = [0, 0];

    this.buildLights();
    this.buildHall();
    this.buildTable();
    this.buildNet();
    this.buildScoreboard();
    this.buildBall();
    this.me = this.buildPaddle(true);
    this.opp = this.buildPaddle(false);
    this.players = { me: this.buildPlayer(SHIRT.me, 1), opp: this.buildPlayer(SHIRT.opp, -1) };
    this.buildEffects();
    this.buildRetro();
    this.resize();

    // Compile every shader now, then hide the effects until they are needed.
    this.renderer.compile(this.scene, this.view);
    for (const m of [...this.rings, ...this.flashes, ...this.sparkPool]) m.visible = false;
    // Signs use the pixel font: draw them again once it has loaded.
    document.fonts?.load(`12px ${PIXEL_FONT}`).then(() => {
      for (const t of this.signs) t.redraw();
    }, () => {});
  }

  // ---------- building ----------

  buildLights() {
    this.scene.add(new THREE.HemisphereLight(0xe6ebff, 0x3c2420, 1.25));
    // The lamps over the table: one hard-shadowed key light.
    const key = new THREE.SpotLight(0xfff2dc, 2.4, 0, 0.78, 0.55, 0);
    key.position.set(0.5, 6.2, 0.9);
    key.target.position.set(0, FLOOR, 0);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 3;
    key.shadow.camera.far = 9.5;
    key.shadow.bias = -0.0006;
    this.scene.add(key, key.target);
    // Fill from behind the player, so the faces turned to the camera are lit.
    const fill = new THREE.DirectionalLight(0xdfe7ff, 0.6);
    fill.position.set(-1.2, 2.6, 5);
    this.scene.add(fill);
  }

  flat(mesh, y) {
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = y;
    return mesh;
  }

  buildHall() {
    const court = new THREE.Mesh(
      new THREE.PlaneGeometry(9.2, 13.4),
      lambert({ map: pixelTexture(128, 128, (g, w, h) => speckle(g, w, h, C.court, 0.09, 7), { repeat: [4.6, 6.7] }) }),
    );
    court.receiveShadow = true;
    this.scene.add(this.flat(court, FLOOR));

    const outer = new THREE.Mesh(
      new THREE.PlaneGeometry(70, 70),
      lambert({ map: pixelTexture(64, 64, (g, w, h) => speckle(g, w, h, C.outer, 0.12, 11), { repeat: [35, 35] }) }),
    );
    this.scene.add(this.flat(outer, FLOOR - 0.004));

    // Low barriers around the court, with the event's name on them.
    const board = pixelTexture(256, 64, (g, w, h) => {
      g.fillStyle = C.barrier;
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#0b1440';
      g.fillRect(0, 0, w, 6);
      g.fillRect(0, h - 6, w, 6);
      g.fillStyle = C.gold;
      g.fillRect(0, 6, w, 2);
      signText(g, 'TABLE TENNIS', w / 2, h / 2 - 7, 16, '#f3efe6');
      signText(g, 'ONLINE · OPEN', w / 2, h / 2 + 12, 10, C.gold);
    });
    this.signs = [board];
    const side = lambert({ color: 0x0b1440 });
    const face = lambert({ map: board });
    const panelGeo = new THREE.BoxGeometry(2.3, 0.62, 0.05);
    const panel = (x, z, ry) => {
      const m = new THREE.Mesh(panelGeo, [side, side, side, side, face, side]);
      m.position.set(x, FLOOR + 0.31, z);
      m.rotation.y = ry;
      m.receiveShadow = true;
      this.scene.add(m);
    };
    for (const x of [-3.45, -1.15, 1.15, 3.45]) {
      panel(x, -6.7, 0);
      panel(x, 6.7, Math.PI);
    }
    for (const z of [-5.75, -3.45, -1.15, 1.15, 3.45, 5.75]) {
      panel(-4.6, z, Math.PI / 2);
      panel(4.6, z, -Math.PI / 2);
    }

    // Stands with a seated crowd drawn in pixels: two frames each, swapped to animate.
    const crowd = (seed) =>
      pixelTexture(
        256,
        64,
        (g, w) => {
          const r = rng(seed);
          g.clearRect(0, 0, w, 64);
          for (let f = 0; f < 2; f++) {
            const top = 32 * f;
            g.fillStyle = '#1c1f2b'; // seat backs
            g.fillRect(0, top + 24, w, 8);
            for (let x = 1; x < w - 7; x += 8) {
              if (r() < 0.15) continue; // an empty seat
              const shirt = CROWD[Math.floor(r() * CROWD.length)];
              const skin = SKINS[Math.floor(r() * SKINS.length)];
              const hop = f === 1 && r() < 0.5 ? 2 : 0;
              const y = top + 12 - hop + Math.floor(r() * 2);
              g.fillStyle = shirt;
              g.fillRect(x, y + 5, 7, top + 26 - y - 5);
              g.fillStyle = skin;
              g.fillRect(x + 1, y, 5, 5);
              if (hop) g.fillRect(x + (r() < 0.5 ? -1 : 7), y - 3, 1, 6); // a waving arm
            }
          }
        },
        { mips: false },
      );
    this.crowds = [crowd(21), crowd(34)];
    for (const t of this.crowds) {
      t.wrapS = THREE.RepeatWrapping;
      t.copies = [];
    }
    const concrete = lambert({ color: 0x2c303b });
    const stand = (length, along, normal, start) => {
      for (let k = 0; k < 6; k++) {
        const d = start + k * 0.85;
        const height = 0.42 * (k + 1);
        const step = new THREE.Mesh(new THREE.BoxGeometry(along ? length : 0.85, height, along ? 0.85 : length), concrete);
        // Each row gets its own copy of the picture, shifted, so rows differ.
        const people = this.crowds[k % 2];
        const map = people.clone();
        map.repeat.set(length / 4, 0.5);
        map.offset.x = k * 0.37;
        people.copies.push(map);
        const fans = new THREE.Mesh(new THREE.PlaneGeometry(length, 0.9), lambert({ map, alphaTest: 0.5, color: 0x9c9ca8 }));
        if (along) {
          step.position.set(0, FLOOR + height / 2, normal * d);
          fans.position.set(0, FLOOR + height + 0.45, normal * (d + 0.25));
          fans.rotation.y = normal > 0 ? Math.PI : 0;
        } else {
          step.position.set(normal * d, FLOOR + height / 2, 0);
          fans.position.set(normal * (d + 0.25), FLOOR + height + 0.45, 0);
          fans.rotation.y = normal > 0 ? -Math.PI / 2 : Math.PI / 2;
        }
        this.scene.add(step, fans);
      }
    };
    stand(16, true, -1, 8.2);
    stand(16, true, 1, 8.2);
    stand(14, false, -1, 6.2);
    stand(14, false, 1, 6.2);

    // Walls, a banner, high windows and the lamps in the roof.
    const wall = lambert({
      map: pixelTexture(64, 64, (g, w, h) => {
        speckle(g, w, h, C.wall, 0.1, 5);
        g.fillStyle = 'rgba(0,0,0,0.35)';
        g.fillRect(0, 0, 1, h);
        g.fillRect(0, h - 1, w, 1);
      }, { repeat: [12, 4] }),
    });
    for (const [x, z, ry] of [[0, -14.5, 0], [0, 14.5, Math.PI], [-12, 0, Math.PI / 2], [12, 0, -Math.PI / 2]]) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(30, 14), wall);
      m.position.set(x, FLOOR + 7, z);
      m.rotation.y = ry;
      this.scene.add(m);
    }
    const banner = pixelTexture(256, 32, (g, w, h) => {
      g.fillStyle = '#b0241f';
      g.fillRect(0, 0, w, h);
      g.fillStyle = C.gold;
      g.fillRect(0, 2, w, 1);
      g.fillRect(0, h - 3, w, 1);
      signText(g, 'TABLE TENNIS ONLINE', w / 2, h / 2, 12, '#f3efe6');
    });
    this.signs.push(banner);
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.1), lambert({ map: banner }));
    flag.position.set(0, FLOOR + 5.6, -14.4);
    this.scene.add(flag);
    const glass = new THREE.MeshBasicMaterial({ color: 0x6f8fc9 });
    for (let i = -5; i <= 5; i++) {
      const win = new THREE.Mesh(new THREE.PlaneGeometry(1.8, 1.2), glass);
      win.position.set(i * 2.4, FLOOR + 9, -14.45);
      this.scene.add(win);
    }
    const lamp = new THREE.MeshBasicMaterial({ color: 0xfff4d6 });
    const lampGeo = new THREE.BoxGeometry(2.2, 0.12, 0.45);
    for (const x of [-3, 0, 3]) {
      for (const z of [-4.5, -1.5, 1.5, 4.5]) {
        const m = new THREE.Mesh(lampGeo, lamp);
        m.position.set(x, FLOOR + 10.6, z);
        this.scene.add(m);
      }
    }
    const roof = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), lambert({ color: 0x14172a }));
    roof.rotation.x = Math.PI / 2;
    roof.position.y = FLOOR + 11;
    this.scene.add(roof);
  }

  buildTable() {
    const top = pixelTexture(256, 460, (g, w, h) => {
      speckle(g, w, h, C.table, 0.035, 3);
      g.fillStyle = C.line;
      const edge = Math.max(2, Math.round((0.02 / TABLE.W) * w));
      g.fillRect(0, 0, w, edge);
      g.fillRect(0, h - edge, w, edge);
      g.fillRect(0, 0, edge, h);
      g.fillRect(w - edge, 0, edge, h);
      g.fillRect(Math.floor(w / 2) - 1, 0, 2, h);
    });
    const edgeMat = lambert({ color: C.tableEdge });
    const slab = new THREE.Mesh(new THREE.BoxGeometry(TABLE.W, 0.025, TABLE.L), [
      edgeMat,
      edgeMat,
      lambert({ map: top }),
      edgeMat,
      edgeMat,
      edgeMat,
    ]);
    slab.position.y = -0.0125;
    slab.castShadow = true;
    slab.receiveShadow = true;
    this.scene.add(slab);

    const metal = lambert({ color: C.metal });
    const add = (geo, x, y, z) => {
      const m = new THREE.Mesh(geo, metal);
      m.position.set(x, y, z);
      m.castShadow = true;
      this.scene.add(m);
    };
    add(new THREE.BoxGeometry(TABLE.W - 0.12, 0.045, TABLE.L - 0.16), 0, -0.048, 0);
    const legH = TABLE.H - 0.07;
    const legGeo = new THREE.BoxGeometry(0.045, legH, 0.045);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) add(legGeo, sx * (TABLE.HW - 0.12), FLOOR + legH / 2, sz * (TABLE.HL - 0.28));
    }
    const barGeo = new THREE.BoxGeometry(TABLE.W - 0.28, 0.035, 0.035);
    for (const sz of [-1, 1]) add(barGeo, 0, FLOOR + 0.16, sz * (TABLE.HL - 0.28));
    add(new THREE.BoxGeometry(0.05, 0.05, TABLE.L - 0.6), 0, FLOOR + 0.16, 0);
  }

  buildNet() {
    const width = TABLE.W + NET.OVERHANG * 2;
    const mesh = pixelTexture(
      256,
      24,
      (g, w, h) => {
        g.clearRect(0, 0, w, h);
        g.fillStyle = 'rgba(10,14,32,0.5)';
        g.fillRect(0, 0, w, h);
        g.fillStyle = 'rgba(10,14,32,0.85)';
        for (let x = 0; x < w; x += 3) g.fillRect(x, 0, 1, h);
        for (let y = 0; y < h; y += 3) g.fillRect(0, y, w, 1);
        g.fillStyle = C.line;
        g.fillRect(0, 0, w, 4);
      },
      { mips: false },
    );
    const net = new THREE.Mesh(
      new THREE.PlaneGeometry(width, NET.H),
      new THREE.MeshLambertMaterial({ map: mesh, transparent: true, side: THREE.DoubleSide, depthWrite: false }),
    );
    net.position.y = NET.H / 2;
    net.renderOrder = 1;
    this.scene.add(net);

    const dark = lambert({ color: 0x1d2030 });
    const postGeo = new THREE.BoxGeometry(0.02, NET.H + 0.035, 0.03);
    const clampGeo = new THREE.BoxGeometry(0.05, 0.03, 0.06);
    for (const sx of [-1, 1]) {
      const post = new THREE.Mesh(postGeo, dark);
      post.position.set((sx * width) / 2, (NET.H + 0.035) / 2 - 0.02, 0);
      const grip = new THREE.Mesh(clampGeo, dark);
      grip.position.set(sx * (TABLE.HW + 0.03), -0.012, 0);
      post.castShadow = true;
      this.scene.add(post, grip);
    }
  }

  // The umpire's flip-card scoreboard beside the table.
  buildScoreboard() {
    this.scoreTex = pixelTexture(
      96,
      48,
      (g, w, h) => {
        g.fillStyle = '#101321';
        g.fillRect(0, 0, w, h);
        const card = (x, color, n) => {
          g.fillStyle = color;
          g.fillRect(x, 6, 40, 36);
          g.fillStyle = 'rgba(0,0,0,0.35)';
          g.fillRect(x, 23, 40, 2);
          signText(g, String(n), x + 20, 25, 16, '#f3efe6');
        };
        card(4, '#c62a24', this.score?.[0] ?? 0);
        card(52, '#2259b8', this.score?.[1] ?? 0);
      },
      { mips: false },
    );
    this.signs.push(this.scoreTex);
    const group = new THREE.Group();
    const dark = lambert({ color: 0x15182a });
    const face = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.33, 0.05), [dark, dark, dark, dark, lambert({ map: this.scoreTex }), dark]);
    face.position.y = FLOOR + 0.86;
    face.castShadow = true;
    const legGeo = new THREE.BoxGeometry(0.03, 0.7, 0.03);
    for (const sx of [-1, 1]) {
      const leg = new THREE.Mesh(legGeo, dark);
      leg.position.set(sx * 0.26, FLOOR + 0.35, 0);
      group.add(leg);
    }
    group.add(face);
    group.position.set(-(TABLE.HW + 0.95), 0, 0.45);
    group.rotation.y = 0.55;
    this.scene.add(group);
  }

  buildBall() {
    const r = BALL_R * BALL_DRAW;
    this.ball = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.SphereGeometry(r, 12, 8),
      lambert({ color: C.ball, emissive: 0xfff0d8, emissiveIntensity: 0.45 }),
    );
    // A dark rim drawn round it keeps it readable against anything.
    const rim = new THREE.Mesh(
      new THREE.SphereGeometry(r * 1.32, 10, 6),
      new THREE.MeshBasicMaterial({ color: 0x0a0a12, side: THREE.BackSide }),
    );
    this.ball.add(rim, body);
    this.ball.renderOrder = 3;
    this.scene.add(this.ball);

    const dot = pixelTexture(
      16,
      16,
      (g) => {
        g.fillStyle = '#fff';
        g.beginPath();
        g.arc(8, 8, 7, 0, Math.PI * 2);
        g.fill();
      },
      { mips: false },
    );
    this.ballShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: dot, color: 0x000000, transparent: true, depthWrite: false }),
    );
    this.flat(this.ballShadow, 0.002);
    this.ballShadow.renderOrder = 2;
    this.scene.add(this.ballShadow);

    const trailGeo = new THREE.SphereGeometry(r * 0.85, 8, 6);
    this.trailMeshes = [];
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(trailGeo, new THREE.MeshBasicMaterial({ color: 0xfff0c0, transparent: true, depthWrite: false }));
      m.visible = false;
      this.scene.add(m);
      this.trailMeshes.push(m);
    }
  }

  buildPaddle(mine) {
    const group = new THREE.Group();
    const R = PADDLE.R;
    // My paddle is between the camera and the ball, so it must be see-through.
    const see = mine ? { transparent: true, opacity: 0.8 } : {};
    const wood = lambert({ color: C.wood, ...see });
    const red = lambert({ color: C.red, ...see });
    const black = lambert({ color: C.black, ...see });

    const blade = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 0.007, 20), wood);
    blade.rotation.x = Math.PI / 2;
    const faceGeo = new THREE.CylinderGeometry(R * 0.96, R * 0.96, 0.004, 20);
    // Both paddles show the camera their red side; the hidden sides are black.
    const near = new THREE.Mesh(faceGeo, red);
    near.rotation.x = Math.PI / 2;
    near.position.z = 0.0055;
    const far = new THREE.Mesh(faceGeo, black);
    far.rotation.x = Math.PI / 2;
    far.position.z = -0.0055;
    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.1, 0.024), wood);
    handle.position.y = -(R + 0.045);
    const butt = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.025, 0.028), wood);
    butt.position.y = -(R + 0.09);
    const neck = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.03, 0.014), wood);
    neck.position.y = -(R - 0.005);
    for (const m of [blade, near, far, handle, butt, neck]) {
      m.castShadow = true;
      group.add(m);
    }
    group.renderOrder = 4;
    this.scene.add(group);
    return { group, dir: mine ? 1 : -1, materials: mine ? [wood, red, black] : [], lean: 0, pitch: 0 };
  }

  /**
   * A low-poly player. dir +1 stands at the near end facing the far end, -1
   * the other way. Limbs are placed each frame by two-bone IK, so the playing
   * hand is always on the paddle.
   */
  buildPlayer(shirtColor, dir) {
    const mat = (color) => new THREE.MeshLambertMaterial({ color, flatShading: true });
    const shirt = mat(shirtColor);
    const skin = mat(C.skin);
    const shorts = mat(C.shorts);
    const shoe = mat(C.shoe);
    const hair = mat(dir > 0 ? 0x1b1410 : 0x4a2a17);
    const box = (w, h, d, m) => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      b.castShadow = true;
      return b;
    };
    const root = new THREE.Group();
    const hips = new THREE.Group();
    root.add(hips);
    const pants = box(0.36, 0.2, 0.22, shorts);
    pants.position.y = -0.03;
    hips.add(pants);
    const torso = new THREE.Group();
    torso.position.y = 0.06;
    hips.add(torso);
    const chest = box(0.38, 0.5, 0.22, shirt);
    chest.position.y = 0.25;
    const neck = box(0.08, 0.07, 0.08, skin);
    neck.position.y = 0.53;
    torso.add(chest, neck);
    const head = new THREE.Group();
    head.position.y = 0.58;
    torso.add(head);
    // A face of a few pixels on the side that looks down the table.
    const look = lambert({
      map: pixelTexture(
        8,
        10,
        (g) => {
          g.fillStyle = '#d9a072';
          g.fillRect(0, 0, 8, 10);
          g.fillStyle = dir > 0 ? '#1b1410' : '#4a2a17';
          g.fillRect(0, 0, 8, 2);
          g.fillStyle = '#1a1220';
          g.fillRect(2, 4, 1, 1);
          g.fillRect(5, 4, 1, 1);
          g.fillStyle = '#a5603f';
          g.fillRect(3, 7, 2, 1);
        },
        { mips: false },
      ),
    });
    const sides = [skin, skin, skin, skin, skin, skin];
    sides[dir > 0 ? 5 : 4] = look;
    const face = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.22, 0.2), sides);
    face.castShadow = true;
    face.position.y = 0.1;
    const cap = box(0.205, 0.07, 0.215, hair);
    cap.position.y = 0.22;
    const back = box(0.205, 0.13, 0.05, hair);
    back.position.set(0, 0.15, dir * 0.085);
    head.add(face, cap, back);

    const anchor = (parent, x, y, z) => {
      const o = new THREE.Object3D();
      o.position.set(x, y, z);
      parent.add(o);
      return o;
    };
    // Right is +x for the near player and -x for the far one.
    const right = dir;
    const parts = {
      shoulderR: anchor(torso, right * 0.22, 0.47, 0),
      shoulderL: anchor(torso, -right * 0.22, 0.47, 0),
      hipR: anchor(hips, right * 0.1, -0.08, 0),
      hipL: anchor(hips, -right * 0.1, -0.08, 0),
    };
    const seg = (w, d, m) => box(w, 1, d, m); // unit length, stretched to fit
    const limbs = {
      upperR: seg(0.09, 0.09, shirt),
      lowerR: seg(0.075, 0.075, skin),
      upperL: seg(0.09, 0.09, shirt),
      lowerL: seg(0.075, 0.075, skin),
      handR: box(0.07, 0.08, 0.07, skin),
      handL: box(0.07, 0.08, 0.07, skin),
      thighR: seg(0.14, 0.15, skin),
      shinR: seg(0.11, 0.12, skin),
      thighL: seg(0.14, 0.15, skin),
      shinL: seg(0.11, 0.12, skin),
      shoeR: box(0.11, 0.07, 0.25, shoe),
      shoeL: box(0.11, 0.07, 0.25, shoe),
    };
    this.scene.add(root, ...Object.values(limbs));
    const all = [root, ...Object.values(limbs)];
    return { root, hips, torso, head, ...parts, limbs, all, dir, x: 0, vx: 0, phase: 0, shown: true };
  }

  buildEffects() {
    const ringGeo = new THREE.RingGeometry(0.72, 1, 12);
    this.rings = [];
    for (let i = 0; i < 6; i++) {
      const ring = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({ color: 0xfff6dd, transparent: true, depthWrite: false, side: THREE.DoubleSide }),
      );
      this.flat(ring, 0.004);
      ring.renderOrder = 3;
      this.rings.push(ring);
    }
    const star = pixelTexture(
      16,
      16,
      (g) => {
        g.fillStyle = '#fff';
        g.fillRect(7, 0, 2, 16);
        g.fillRect(0, 7, 16, 2);
        g.fillRect(5, 5, 6, 6);
        g.fillRect(3, 3, 2, 2);
        g.fillRect(11, 3, 2, 2);
        g.fillRect(3, 11, 2, 2);
        g.fillRect(11, 11, 2, 2);
      },
      { mips: false },
    );
    this.flashes = [];
    for (let i = 0; i < 3; i++) {
      this.flashes.push(
        new THREE.Sprite(
          new THREE.SpriteMaterial({ map: star, color: 0xffe9b0, transparent: true, depthWrite: false, depthTest: false }),
        ),
      );
    }
    for (const m of [...this.rings, ...this.flashes]) {
      m.scale.setScalar(0.001);
      this.scene.add(m);
    }
    const sparkGeo = new THREE.BoxGeometry(0.012, 0.012, 0.012);
    const sparkMat = new THREE.MeshBasicMaterial({ color: 0xffd98a });
    this.sparkPool = [];
    for (let i = 0; i < 30; i++) {
      const m = new THREE.Mesh(sparkGeo, sparkMat);
      this.scene.add(m);
      this.sparkPool.push(m);
    }
  }

  // Low resolution picture, then a pass that scales it up with dithering.
  buildRetro() {
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      generateMipmaps: false,
      depthBuffer: true,
    });
    // sRGB storage keeps the dark colours from banding.
    this.target.texture.colorSpace = THREE.SRGBColorSpace;
    this.post = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        uniforms: {
          image: { value: this.target.texture },
          low: { value: new THREE.Vector2(1, 1) },
          pixel: { value: 2 },
          levels: { value: 31 },
          scan: { value: 0.16 },
          vignette: { value: 0.5 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = vec4(position.xy, 0.0, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform sampler2D image;
          uniform vec2 low;
          uniform float pixel;
          uniform float levels;
          uniform float scan;
          uniform float vignette;
          varying vec2 vUv;
          float bayer2(vec2 a) { a = floor(a); return fract(dot(a, vec2(0.5, a.y * 0.75))); }
          float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
          vec3 toSRGB(vec3 c) {
            c = clamp(c, 0.0, 1.0);
            return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
          }
          void main() {
            vec2 cell = floor(gl_FragCoord.xy / pixel);
            vec2 uv = (cell + 0.5) / low;
            vec3 c = toSRGB(texture2D(image, uv).rgb);
            vec2 q = (uv - 0.5) * vec2(1.0, 0.9);
            c *= 1.0 - vignette * pow(length(q) * 1.3, 3.0);
            c = floor(c * levels + bayer4(cell)) / levels;
            if (pixel >= 2.0 && mod(gl_FragCoord.y, pixel) < 1.0) c *= 1.0 - scan;
            gl_FragColor = vec4(c, 1.0);
          }`,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.post.frustumCulled = false;
    this.postScene = new THREE.Scene();
    this.postScene.add(this.post);
    this.postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  // ---------- screen and camera ----------

  setRetro(on) {
    this.retro = !!on;
    localStorage.setItem(SCREEN_KEY, this.retro ? 'retro' : 'sharp');
    this.resize();
  }

  /**
   * Fit the camera to the window: tight enough that the table is large, loose
   * enough that the table, both paddles and a high ball stay on screen.
   */
  resize() {
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    const dpr = window.devicePixelRatio || 1;
    this.renderer.setPixelRatio(this.retro ? Math.min(dpr, 3) : Math.min(dpr, 2));
    this.renderer.setSize(w, h, false);
    this.width = w;
    this.height = h;

    const buffer = this.renderer.getDrawingBufferSize(this.size);
    const pixel = Math.max(2, Math.round(Math.min(buffer.x, buffer.y) / RETRO_ROWS));
    const lw = Math.ceil(buffer.x / pixel);
    const lh = Math.ceil(buffer.y / pixel);
    this.target.setSize(lw, lh);
    const u = this.post.material.uniforms;
    u.low.value.set(lw, lh);
    u.pixel.value = pixel;
    u.scan.value = pixel >= 3 ? 0.2 : 0.1;

    const cam = this.camera;
    cam.aspect = w / h;
    const t = clamp((cam.aspect - 0.62) / (1.35 - 0.62), 0, 1); // 0 portrait, 1 landscape
    cam.fov = lerp(58, 40, t);
    const target = this.baseTarget.set(0, 0, lerp(0.05, -0.12, t));
    const offset = new THREE.Vector3(0, lerp(2.85, 0.98, t), lerp(2.6, 3.2, t));
    const roam = lerp(0.86, 1.02, t); // how far sideways the paddle must stay visible
    const topLimit = 0.8; // leave room for the scoreboard
    const must = [
      [TABLE.HW, 0, -TABLE.HL],
      [0.5, 0.42, -PADDLE.PLANE_Z],
      [0, 0.75, 0],
      [0, 0.6, 1.0], // a high bounce on my side
      [roam, 0.1, PADDLE.PLANE_Z],
      [0, PADDLE.Y_MIN - 0.02, PADDLE.PLANE_Z],
    ];
    for (let s = 0.5; s < 4; s *= 1.02) {
      cam.position.copy(target).addScaledVector(offset, s);
      cam.lookAt(target);
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld(true);
      const fits = must.every(([x, y, z]) => {
        const p = this.tmp.set(x, y, z).project(cam);
        return Math.abs(p.x) <= 0.97 && p.y >= -0.97 && p.y <= topLimit;
      });
      if (fits) break;
    }
    this.view.aspect = cam.aspect;
    this.view.near = cam.near;
    this.view.far = cam.far;
  }

  /** Where a screen point falls on the local player's paddle plane. */
  pointerToPlane(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((clientY - rect.top) / rect.height) * 2 - 1);
    const o = this.camera.position;
    const d = this.tmp.set(nx, ny, 0.5).unproject(this.camera).sub(o);
    if (d.z > -1e-6) return null;
    const k = (PADDLE.PLANE_Z - o.z) / d.z;
    return { x: o.x + d.x * k, y: o.y + d.y * k };
  }

  /** Screen position (CSS pixels) of a world point. */
  worldToScreen(x, y, z) {
    const rect = this.canvas.getBoundingClientRect();
    const p = this.tmp.set(x, y, z).project(this.camera);
    return {
      x: rect.left + ((p.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - p.y) / 2) * rect.height,
    };
  }

  /** Tour the hall (behind the menus) or watch from behind the paddle. */
  setAttract(on) {
    if (on && !this.attract && this.blend < 0.02) this.orbit = 0;
    this.attract = on;
  }

  /** Shake the picture a little, e.g. on a hard hit. */
  kick(strength) {
    this.shake = Math.min(1, this.shake + strength);
  }

  updateView(dt) {
    const base = this.camera;
    // Playing: the fitted camera, drifting a little after the paddle.
    this.drift += (clamp(this.focusX, -1.2, 1.2) - this.drift) * (1 - Math.exp(-dt * 2.5));
    const pPlay = this.pa.copy(base.position);
    pPlay.x += this.drift * 0.09;
    const look = this.v[0].copy(this.baseTarget);
    look.x += this.drift * 0.04;
    this.m4.lookAt(pPlay, look, UP);
    this.qa.setFromRotationMatrix(this.m4);

    // Menus: a slow tour round the table.
    this.blend += ((this.attract ? 1 : 0) - this.blend) * (1 - Math.exp(-dt * 2));
    const e = smooth(clamp(this.blend, 0, 1));
    if (e > 0.001) {
      this.orbit += dt * 0.12;
      const a = this.orbit;
      const pTour = this.pb.set(Math.sin(a) * 4.6, 1.3 + Math.sin(a * 0.6) * 0.3, Math.cos(a) * 4.6);
      this.m4.lookAt(pTour, this.v[1].set(0, -0.2, 0), UP);
      this.qb.setFromRotationMatrix(this.m4);
      this.view.position.lerpVectors(pPlay, pTour, e);
      this.view.quaternion.slerpQuaternions(this.qa, this.qb, e);
    } else {
      this.view.position.copy(pPlay);
      this.view.quaternion.copy(this.qa);
    }
    const fov = lerp(base.fov, 44, e);
    if (this.view.fov !== fov || this.view.aspect !== base.aspect) {
      this.view.fov = fov;
      this.view.aspect = base.aspect;
      this.view.updateProjectionMatrix();
    }

    // Shake: a quick decaying wobble rather than random jumps.
    this.shake *= Math.exp(-dt * 9);
    if (this.shake > 0.002) {
      this.shakeT += dt;
      const amp = this.shake * 0.014;
      this.view.position.x += Math.sin(this.shakeT * 71) * amp;
      this.view.position.y += Math.sin(this.shakeT * 53 + 1.3) * amp;
    }
    this.view.updateMatrixWorld(true);
    return e;
  }

  // ---------- things in the scene ----------

  /** swing runs 1 -> 0 over the stroke; vx, vy (m/s) lean the paddle into its motion. */
  setPaddle(who, x, y, swing, opacity = 1, vx = 0, vy = 0) {
    const { group, dir, materials } = who;
    const s = swing > 0 ? Math.sin(swing * Math.PI) : 0;
    who.lean += (clamp(vx * 0.06, -0.3, 0.3) - who.lean) * 0.25;
    who.pitch += (clamp(vy * 0.05, -0.15, 0.3) - who.pitch) * 0.25;
    group.position.set(x, y + s * 0.04, dir * (PADDLE.PLANE_Z - s * 0.13));
    group.rotation.set(
      dir * (-0.22 - s * 0.55 - who.pitch),
      0,
      -clamp(x * 0.85, -0.95, 0.95) - who.lean * dir,
    );
    for (const m of materials) m.opacity = opacity;
  }

  setBall(x, y, z, visible) {
    this.ball.visible = visible;
    this.ballShadow.visible = visible;
    if (!visible) {
      for (const m of this.trailMeshes) m.visible = false;
      this.trail.length = 0;
      return;
    }
    this.ball.position.set(x, y, z);

    // Shadow straight below: on the table if the ball is over it, else the floor.
    const overTable = Math.abs(x) <= TABLE.HW && Math.abs(z) <= TABLE.HL && y >= 0;
    const ground = overTable ? 0 : FLOOR;
    const height = Math.max(0, y - ground - BALL_R);
    const size = BALL_R * (2.4 + height * 1.6);
    this.ballShadow.position.set(x, ground + 0.003, z);
    this.ballShadow.scale.set(size, size, 1);
    this.ballShadow.material.opacity = (overTable ? 0.55 : 0.4) / (1 + height * 2);

    this.trail.unshift({ x, y, z });
    if (this.trail.length > this.trailMeshes.length * 2) this.trail.length = this.trailMeshes.length * 2;
    for (let i = 0; i < this.trailMeshes.length; i++) {
      const m = this.trailMeshes[i];
      const p = this.trail[(i + 1) * 2 - 1];
      if (!p) {
        m.visible = false;
        continue;
      }
      const f = 1 - (i + 1) / (this.trailMeshes.length + 1);
      m.visible = true;
      m.position.set(p.x, p.y, p.z);
      m.scale.setScalar(0.35 + f * 0.6);
      m.material.opacity = f * 0.3;
    }
  }

  /** Forget the trail, e.g. when the ball is moved rather than flies. */
  cutTrail() {
    this.trail.length = 0;
  }

  setScore(mine, theirs) {
    if (this.score[0] === mine && this.score[1] === theirs) return;
    this.score = [mine, theirs];
    this.scoreTex.redraw();
  }

  /** The crowd jumps up for a while; bigger for longer rallies. */
  cheer(strength = 1) {
    this.cheering = Math.max(this.cheering, clamp(strength, 0.5, 2.5));
  }

  // Place a player's body round their paddle: footwork, crouch, arms, legs.
  updatePlayer(p, paddle, dt, visible) {
    if (p.shown !== visible) {
      for (const o of p.all) o.visible = visible;
      p.shown = visible;
    }
    if (!visible) return;
    const v = this.v;
    const dir = p.dir;
    const right = dir;
    const fwd = -dir; // towards the net

    paddle.group.updateMatrixWorld(true);
    const hand = paddle.group.localToWorld(v[1].set(0, -(PADDLE.R + 0.05), 0));
    const px = paddle.group.position.x;

    // Footwork: the body follows the paddle more slowly than the paddle moves.
    [p.x, p.vx] = spring(p.x, p.vx, clamp(px - right * 0.3, -2.4, 2.4), 9, dt);
    const moving = Math.min(1, Math.abs(p.vx) / 0.6);
    p.phase += Math.abs(p.vx) * dt * 14;

    p.root.position.set(p.x, 0, dir * (PADDLE.PLANE_Z + 0.42));
    p.hips.position.y = FLOOR + 0.86;
    p.torso.rotation.set(fwd * 0.18, clamp(dir * (px - p.x) * 0.6, -0.45, 0.45), 0);
    p.root.updateMatrixWorld(true);

    // If the arm cannot reach the paddle, step and crouch towards it.
    const arm = 0.31;
    const shoulder = p.shoulderR.getWorldPosition(v[2]);
    const reach = v[3].subVectors(hand, shoulder);
    const dist = reach.length();
    const easy = arm * 2 * 0.93;
    if (dist > easy) {
      reach.multiplyScalar((dist - easy) / dist);
      const dz = fwd > 0 ? clamp(reach.z, 0, 0.3) : clamp(reach.z, -0.3, 0);
      p.root.position.x += reach.x;
      p.root.position.z += dz;
      p.hips.position.y += clamp(reach.y, -0.36, 0.06);
      p.torso.rotation.x += fwd * clamp(-reach.y * 0.8, 0, 0.35);
      p.root.updateMatrixWorld(true);
    }
    // Look at the ball.
    const bx = this.ball.visible ? this.ball.position.x : px;
    p.head.rotation.set(fwd * 0.12, clamp(-dir * (bx - p.root.position.x) * 0.35, -0.6, 0.6), 0);

    const L = p.limbs;
    const elbow = v[4];
    const end = v[5];
    // Playing arm: shoulder to the paddle handle, elbow down and out.
    p.shoulderR.getWorldPosition(shoulder);
    this.solveLimb(shoulder, hand, arm, arm, v[6].set(right * 0.7, -1, -fwd * 0.4), elbow, end);
    this.placeSegment(L.upperR, shoulder, elbow);
    this.placeSegment(L.lowerR, elbow, end);
    L.handR.position.copy(end);
    L.handR.quaternion.copy(paddle.group.quaternion);
    // Free arm: hand in front of the other hip, balancing.
    p.shoulderL.getWorldPosition(shoulder);
    p.hipL.getWorldPosition(v[7]);
    v[7].x += -right * 0.12;
    v[7].y += 0.2 + Math.sin(p.phase) * 0.03 * moving;
    v[7].z += fwd * 0.3;
    this.solveLimb(shoulder, v[7], arm, arm, v[6].set(-right * 0.8, -1, -fwd * 0.6), elbow, end);
    this.placeSegment(L.upperL, shoulder, elbow);
    this.placeSegment(L.lowerL, elbow, end);
    L.handL.position.copy(end);
    // Legs: feet planted apart, shuffling while the body moves.
    for (const [side, hip, thigh, shin, shoe, phase] of [
      [right, p.hipR, L.thighR, L.shinR, L.shoeR, p.phase],
      [-right, p.hipL, L.thighL, L.shinL, L.shoeL, p.phase + Math.PI],
    ]) {
      const foot = v[7].set(
        p.root.position.x + side * 0.17,
        FLOOR + 0.05 + Math.max(0, Math.sin(phase)) * 0.06 * moving,
        p.root.position.z + fwd * (0.04 + Math.sin(phase) * 0.05 * moving),
      );
      hip.getWorldPosition(shoulder);
      this.solveLimb(shoulder, foot, 0.44, 0.44, v[6].set(side * 0.3, 0, fwd), elbow, end);
      this.placeSegment(thigh, shoulder, elbow);
      this.placeSegment(shin, elbow, end);
      shoe.position.set(end.x, FLOOR + 0.035, end.z + fwd * 0.05);
    }
  }

  /** Two-bone IK: elbow and the reachable end point for start -> target. */
  solveLimb(start, target, a, b, pole, elbow, end) {
    const d = this.tmp.subVectors(target, start);
    let dist = d.length();
    d.divideScalar(dist || 1);
    dist = clamp(dist, Math.abs(a - b) + 1e-3, (a + b) * 0.999);
    end.copy(start).addScaledVector(d, dist);
    const cos = (a * a + dist * dist - b * b) / (2 * a * dist);
    const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
    pole.addScaledVector(d, -pole.dot(d)).normalize();
    elbow.copy(start).addScaledVector(d, a * cos).addScaledVector(pole, a * sin);
  }

  /** Stretch a unit-length box from a to b. */
  placeSegment(mesh, a, b) {
    const d = this.v[0].subVectors(b, a);
    const len = d.length();
    mesh.position.addVectors(a, b).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(UP, d.divideScalar(len || 1));
    mesh.scale.set(1, len, 1);
  }

  // ---------- effects ----------

  // Take the least recently used mesh from a pool and animate it for `life` seconds.
  play(pool, life, update) {
    const mesh = pool.shift();
    pool.push(mesh);
    const old = this.fx.findIndex((f) => f.mesh === mesh);
    if (old >= 0) this.fx.splice(old, 1);
    mesh.visible = true;
    update(mesh, 0);
    this.fx.push({ mesh, age: 0, life, update });
    return mesh;
  }

  /** Expanding ring where the ball bounced. */
  bounceMark(x, z, onTable = true) {
    const ring = this.play(this.rings, 0.32, (m, k) => {
      const s = 0.03 + k * 0.08;
      m.scale.set(s, s, 1);
      m.material.opacity = (1 - k) * 0.8;
    });
    ring.position.set(x, (onTable ? 0 : FLOOR) + 0.004, z);
  }

  /** Star and sparks where a paddle struck the ball. */
  hitFlash(x, y, z, strength = 0.5) {
    const size = 0.08 + Math.min(1.2, strength) * 0.1;
    const flash = this.play(this.flashes, 0.16, (m, k) => {
      const s = size * (0.6 + k * 0.8);
      m.scale.set(s, s, 1);
      m.material.opacity = 1 - k;
      m.material.rotation = k * 0.8;
    });
    flash.position.set(x, y, z);
    const n = 4 + Math.round(Math.min(1.2, strength) * 5);
    for (let i = 0; i < n; i++) {
      const mesh = this.sparkPool.shift();
      this.sparkPool.push(mesh);
      const old = this.sparks.findIndex((s) => s.mesh === mesh);
      if (old >= 0) this.sparks.splice(old, 1);
      const a = Math.random() * Math.PI * 2;
      const sp = 0.6 + Math.random() * 1.2 * (0.5 + strength);
      mesh.position.set(x, y, z);
      mesh.visible = true;
      this.sparks.push({
        mesh,
        vx: Math.cos(a) * sp,
        vy: Math.abs(Math.sin(a)) * sp + 0.4,
        vz: (Math.random() - 0.5) * sp,
        age: 0,
        life: 0.22 + Math.random() * 0.18,
      });
    }
  }

  updateEffects(dt) {
    for (let i = this.fx.length - 1; i >= 0; i--) {
      const f = this.fx[i];
      f.age += dt;
      const k = f.age / f.life;
      if (k >= 1) {
        f.mesh.visible = false;
        this.fx.splice(i, 1);
      } else {
        f.update(f.mesh, k);
      }
    }
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.age += dt;
      if (s.age >= s.life) {
        s.mesh.visible = false;
        this.sparks.splice(i, 1);
        continue;
      }
      s.vy -= 6 * dt;
      s.mesh.position.x += s.vx * dt;
      s.mesh.position.y += s.vy * dt;
      s.mesh.position.z += s.vz * dt;
      s.mesh.scale.setScalar(1 - s.age / s.life);
    }
    // The crowd: two frames, swapped faster while it cheers.
    this.cheering = Math.max(0, this.cheering - dt * 0.7);
    this.crowdClock += dt * (1.6 + this.cheering * 7);
    const frame = Math.floor(this.crowdClock) % 2;
    this.crowds.forEach((t, i) => {
      for (const copy of t.copies ?? []) copy.offset.y = ((frame + i) % 2) * 0.5;
    });
  }

  render(dt) {
    dt = Math.min(dt, 0.1);
    this.updateEffects(dt);
    const tour = this.updateView(dt);
    this.updatePlayer(this.players.opp, this.opp, dt, true);
    this.updatePlayer(this.players.me, this.me, dt, tour > 0.35);
    if (this.retro) {
      this.renderer.setRenderTarget(this.target);
      this.renderer.render(this.scene, this.view);
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.postScene, this.postCam);
    } else {
      this.renderer.render(this.scene, this.view);
    }
  }
}
