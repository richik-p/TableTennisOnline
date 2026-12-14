// Everything drawn in 3D: table, net, paddles, ball, shadows and small effects.
// Holds no game state; game.js tells it where things are each frame.

import * as THREE from 'three';
import { TABLE, NET, BALL_R, PADDLE } from '../shared/constants.js';

const COLORS = {
  table: '#12666c',
  tableSide: 0x0a3b3f,
  line: '#f6ecd6',
  leg: 0x1c1428,
  me: 0xff6b57,
  opp: 0x4aa8ff,
  wood: 0xd9a066,
  ball: 0xfff6e2,
};

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;

function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// Soft round blob, white on transparent; tinted by the material.
function blobTexture() {
  return canvasTexture(128, 128, (g, w, h) => {
    const grad = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.55)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
  });
}

export class Scene3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setClearColor(0x000000, 0);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 80);
    this.blob = blobTexture();
    this.fx = []; // live effects: { mesh, age, life, update }
    this.trail = [];
    this.tmp = new THREE.Vector3();

    this.buildLights();
    this.buildFloor();
    this.buildTable();
    this.buildNet();
    this.buildBall();
    this.me = this.buildPaddle(COLORS.me, true);
    this.opp = this.buildPaddle(COLORS.opp, false);
    this.buildEffects();
    this.resize();
    // Compile every shader now, then hide the effects until they are needed.
    this.renderer.compile(this.scene, this.camera);
    for (const m of [...this.rings, ...this.flashes]) m.visible = false;
  }

  buildLights() {
    this.scene.add(new THREE.HemisphereLight(0xfff0e0, 0x2a1838, 1.15));
    const key = new THREE.DirectionalLight(0xffffff, 1.7);
    key.position.set(1.6, 4, 2.4);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xff9a6b, 0.5);
    rim.position.set(-2, 1.5, -4);
    this.scene.add(rim);
  }

  flat(mesh, y) {
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = y;
    return mesh;
  }

  buildFloor() {
    const floorY = -TABLE.H;
    // A round pool of light on the floor that fades into the page background.
    const glow = canvasTexture(512, 512, (g, w, h) => {
      const grad = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      grad.addColorStop(0, 'rgba(150,96,138,0.95)');
      grad.addColorStop(0.5, 'rgba(98,58,104,0.8)');
      grad.addColorStop(0.78, 'rgba(58,32,70,0.5)');
      grad.addColorStop(1, 'rgba(30,16,40,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
      g.strokeStyle = 'rgba(255,214,170,0.1)';
      g.lineWidth = 2;
      for (const r of [0.33, 0.6]) {
        g.beginPath();
        g.arc(w / 2, h / 2, (w / 2) * r, 0, Math.PI * 2);
        g.stroke();
      }
    });
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(13, 13),
      new THREE.MeshBasicMaterial({ map: glow, transparent: true, depthWrite: false }),
    );
    this.scene.add(this.flat(floor, floorY));

    const shade = new THREE.Mesh(
      new THREE.PlaneGeometry(TABLE.W * 2.1, TABLE.L * 1.6),
      new THREE.MeshBasicMaterial({
        map: this.blob,
        color: 0x0a0410,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
      }),
    );
    this.scene.add(this.flat(shade, floorY + 0.002));
  }

  buildTable() {
    const top = canvasTexture(512, 920, (g, w, h) => {
      g.fillStyle = COLORS.table;
      g.fillRect(0, 0, w, h);
      // A little sheen down the middle.
      const sheen = g.createLinearGradient(0, 0, w, 0);
      sheen.addColorStop(0, 'rgba(255,255,255,0)');
      sheen.addColorStop(0.5, 'rgba(255,255,255,0.07)');
      sheen.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = sheen;
      g.fillRect(0, 0, w, h);
      g.fillStyle = COLORS.line;
      const edge = Math.round((0.02 / TABLE.W) * w);
      g.fillRect(0, 0, w, edge);
      g.fillRect(0, h - edge, w, edge);
      g.fillRect(0, 0, edge, h);
      g.fillRect(w - edge, 0, edge, h);
      g.globalAlpha = 0.8;
      g.fillRect(w / 2 - 1.5, 0, 3, h);
    });
    const side = new THREE.MeshStandardMaterial({ color: COLORS.tableSide, roughness: 0.7 });
    const surface = new THREE.MeshStandardMaterial({ map: top, roughness: 0.82, metalness: 0 });
    const slab = new THREE.Mesh(new THREE.BoxGeometry(TABLE.W, 0.03, TABLE.L), [
      side,
      side,
      surface,
      side,
      side,
      side,
    ]);
    slab.position.y = -0.015;
    this.scene.add(slab);

    const legMat = new THREE.MeshStandardMaterial({ color: COLORS.leg, roughness: 0.8 });
    const legGeo = new THREE.BoxGeometry(0.05, TABLE.H - 0.03, 0.05);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const leg = new THREE.Mesh(legGeo, legMat);
        leg.position.set(sx * (TABLE.HW - 0.14), -0.03 - (TABLE.H - 0.03) / 2, sz * (TABLE.HL - 0.3));
        this.scene.add(leg);
      }
    }
    const apron = new THREE.Mesh(new THREE.BoxGeometry(TABLE.W - 0.2, 0.07, TABLE.L - 0.5), legMat);
    apron.position.y = -0.065;
    this.scene.add(apron);
  }

  buildNet() {
    const width = TABLE.W + NET.OVERHANG * 2;
    const mesh = canvasTexture(512, 64, (g, w, h) => {
      g.clearRect(0, 0, w, h);
      g.fillStyle = 'rgba(16,10,24,0.42)';
      g.fillRect(0, 0, w, h);
      g.strokeStyle = 'rgba(240,232,214,0.34)';
      g.lineWidth = 1;
      for (let x = 0; x <= w; x += 8) {
        g.beginPath();
        g.moveTo(x + 0.5, 0);
        g.lineTo(x + 0.5, h);
        g.stroke();
      }
      for (let y = 0; y <= h; y += 8) {
        g.beginPath();
        g.moveTo(0, y + 0.5);
        g.lineTo(w, y + 0.5);
        g.stroke();
      }
      g.fillStyle = COLORS.line;
      g.fillRect(0, 0, w, 7);
    });
    const net = new THREE.Mesh(
      new THREE.PlaneGeometry(width, NET.H),
      new THREE.MeshBasicMaterial({
        map: mesh,
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    net.position.y = NET.H / 2;
    net.renderOrder = 1;
    this.scene.add(net);

    const postMat = new THREE.MeshStandardMaterial({ color: 0x2a2034, roughness: 0.5 });
    const postGeo = new THREE.CylinderGeometry(0.011, 0.011, NET.H + 0.03, 12);
    for (const sx of [-1, 1]) {
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set((sx * width) / 2, (NET.H + 0.03) / 2 - 0.02, 0);
      this.scene.add(post);
    }
  }

  buildBall() {
    this.ball = new THREE.Mesh(
      new THREE.SphereGeometry(BALL_R, 28, 18),
      new THREE.MeshStandardMaterial({
        color: COLORS.ball,
        emissive: 0xffa24a,
        emissiveIntensity: 0.38,
        roughness: 0.35,
      }),
    );
    this.scene.add(this.ball);

    this.ballShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: this.blob,
        color: 0x000000,
        transparent: true,
        depthWrite: false,
      }),
    );
    this.flat(this.ballShadow, 0.002);
    this.ballShadow.renderOrder = 2;
    this.scene.add(this.ballShadow);

    const trailGeo = new THREE.SphereGeometry(BALL_R * 0.9, 12, 8);
    this.trailMeshes = [];
    for (let i = 0; i < 7; i++) {
      const m = new THREE.Mesh(
        trailGeo,
        new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, depthWrite: false }),
      );
      m.visible = false;
      this.scene.add(m);
      this.trailMeshes.push(m);
    }
  }

  buildPaddle(color, mine) {
    const group = new THREE.Group();
    const R = PADDLE.R;
    // My paddle is between the camera and the ball, so it must be see-through.
    const see = mine ? { transparent: true, opacity: 0.8 } : {};
    const wood = new THREE.MeshStandardMaterial({ color: COLORS.wood, roughness: 0.7, ...see });
    const rubber = new THREE.MeshStandardMaterial({ color, roughness: 0.55, ...see });
    const dark = new THREE.MeshStandardMaterial({
      color: new THREE.Color(color).multiplyScalar(0.55),
      roughness: 0.6,
      ...see,
    });

    const blade = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 0.008, 48), wood);
    blade.rotation.x = Math.PI / 2;
    const faceGeo = new THREE.CylinderGeometry(R * 0.985, R * 0.985, 0.004, 48);
    // The face that strikes the ball looks down the table; the back faces its owner.
    const front = new THREE.Mesh(faceGeo, rubber);
    front.rotation.x = Math.PI / 2;
    front.position.z = mine ? -0.006 : 0.006;
    const back = new THREE.Mesh(faceGeo, mine ? rubber : dark);
    back.rotation.x = Math.PI / 2;
    back.position.z = mine ? 0.006 : -0.006;
    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.11, 0.022), wood);
    handle.position.y = -(R + 0.045);
    const neck = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.03, 0.014), wood);
    neck.position.y = -(R - 0.005);
    group.add(blade, front, back, handle, neck);
    group.renderOrder = 4;
    this.scene.add(group);
    return { group, dir: mine ? 1 : -1, materials: mine ? [wood, rubber] : [] };
  }

  /**
   * Fit the camera to the window: tight enough that the table is large, loose
   * enough that the table, both paddles and a high ball stay on screen.
   */
  resize() {
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.width = w;
    this.height = h;

    const cam = this.camera;
    cam.aspect = w / h;
    const t = clamp((cam.aspect - 0.62) / (1.35 - 0.62), 0, 1); // 0 portrait, 1 landscape
    cam.fov = lerp(58, 40, t);
    const target = new THREE.Vector3(0, 0, lerp(0.05, -0.12, t));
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

  /** swing runs 1 -> 0 over the stroke; opacity only applies to my own paddle. */
  setPaddle(who, x, y, swing, opacity = 1) {
    const { group, dir, materials } = who;
    const s = swing > 0 ? Math.sin(swing * Math.PI) : 0;
    group.position.set(x, y + s * 0.02, dir * (PADDLE.PLANE_Z - s * 0.13));
    group.rotation.set(dir * (-0.22 - s * 0.55), 0, -clamp(x * 0.85, -0.95, 0.95));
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
    const ground = overTable ? 0 : -TABLE.H;
    const height = Math.max(0, y - ground - BALL_R);
    const size = BALL_R * (2.6 + height * 2.2);
    this.ballShadow.position.set(x, ground + 0.003, z);
    this.ballShadow.scale.set(size, size, 1);
    this.ballShadow.material.opacity = (overTable ? 0.62 : 0.4) / (1 + height * 2.2);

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
      m.scale.setScalar(0.3 + f * 0.55);
      m.material.opacity = f * 0.22;
    }
  }

  /** Forget the trail, e.g. when the ball is moved rather than flies. */
  cutTrail() {
    this.trail.length = 0;
  }

  // Effects are built once and reused, so nothing is allocated or compiled
  // in the middle of a rally.
  buildEffects() {
    const ringGeo = new THREE.RingGeometry(0.72, 1, 32);
    this.rings = [];
    for (let i = 0; i < 6; i++) {
      const ring = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({
          color: 0xfff1d0,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      this.flat(ring, 0.004);
      ring.renderOrder = 3;
      this.rings.push(ring);
    }
    this.flashes = [];
    for (let i = 0; i < 3; i++) {
      this.flashes.push(
        new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: this.blob,
            color: 0xffe2b0,
            transparent: true,
            depthWrite: false,
            depthTest: false,
          }),
        ),
      );
    }
    for (const m of [...this.rings, ...this.flashes]) {
      m.scale.setScalar(0.001);
      this.scene.add(m);
    }
  }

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
    const ring = this.play(this.rings, 0.38, (m, k) => {
      const s = 0.03 + k * 0.085;
      m.scale.set(s, s, 1);
      m.material.opacity = (1 - k) * 0.75;
    });
    ring.position.set(x, (onTable ? 0 : -TABLE.H) + 0.004, z);
  }

  /** Flash where a paddle struck the ball. */
  hitFlash(x, y, z, strength = 0.5) {
    const size = 0.1 + Math.min(1.2, strength) * 0.14;
    const flash = this.play(this.flashes, 0.2, (m, k) => {
      const s = size * (0.5 + k);
      m.scale.set(s, s, 1);
      m.material.opacity = (1 - k) * 0.9;
    });
    flash.position.set(x, y, z);
  }

  render(dt) {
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
    this.renderer.render(this.scene, this.camera);
  }
}
