// 目に見えない量（熱・上昇気流）を見せるための粒子
import * as THREE from 'three';
import { heightFalloff } from './physics.js';

const VERT = /* glsl */`
  attribute float aSize;
  attribute vec4 aColor;
  varying vec4 vColor;
  uniform float uScale;
  void main() {
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uScale / max(0.1, -mv.z);
    gl_Position = projectionMatrix * mv;
  }`;
const FRAG = /* glsl */`
  varying vec4 vColor;
  uniform float uSoft;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c) * 2.0;
    float a = smoothstep(1.0, uSoft, d);
    if (a <= 0.003) discard;
    gl_FragColor = vec4(vColor.rgb, vColor.a * a);
  }`;

export class Particles {
  constructor(max, { additive = false, soft = 0.2 } = {}) {
    this.max = max;
    this.count = 0;
    this.pos = new Float32Array(max * 3);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.s0 = new Float32Array(max); this.s1 = new Float32Array(max);
    this.c0 = new Float32Array(max * 4); this.c1 = new Float32Array(max * 4);
    this.kind = new Uint8Array(max);
    this.geo = new THREE.BufferGeometry();
    this.aPos = new THREE.BufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.aSize = new THREE.BufferAttribute(new Float32Array(max), 1).setUsage(THREE.DynamicDrawUsage);
    this.aColor = new THREE.BufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', this.aPos);
    this.geo.setAttribute('aSize', this.aSize);
    this.geo.setAttribute('aColor', this.aColor);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG,
      uniforms: { uScale: { value: 400 }, uSoft: { value: soft } },
      transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
  }
  spawn(x, y, z, vx, vy, vz, life, s0, s1, c0, c1, kind = 0) {
    if (this.count >= this.max) return;
    const i = this.count++;
    this.pos.set([x, y, z], i * 3);
    this.vel.set([vx, vy, vz], i * 3);
    this.life[i] = 0; this.maxLife[i] = life;
    this.s0[i] = s0; this.s1[i] = s1;
    this.c0.set(c0, i * 4); this.c1.set(c1, i * 4);
    this.kind[i] = kind;
  }
  kill(i) {
    const j = --this.count;
    if (i === j) return;
    this.pos.copyWithin(i * 3, j * 3, j * 3 + 3);
    this.vel.copyWithin(i * 3, j * 3, j * 3 + 3);
    this.life[i] = this.life[j]; this.maxLife[i] = this.maxLife[j];
    this.s0[i] = this.s0[j]; this.s1[i] = this.s1[j];
    this.c0.copyWithin(i * 4, j * 4, j * 4 + 4);
    this.c1.copyWithin(i * 4, j * 4, j * 4 + 4);
    this.kind[i] = this.kind[j];
  }
  update(dt, force) {
    for (let i = this.count - 1; i >= 0; i--) {
      this.life[i] += dt;
      if (this.life[i] >= this.maxLife[i]) { this.kill(i); continue; }
      force(i, this.pos, this.vel, dt, this.kind[i]);
      const k = i * 3;
      this.pos[k] += this.vel[k] * dt;
      this.pos[k + 1] += this.vel[k + 1] * dt;
      this.pos[k + 2] += this.vel[k + 2] * dt;
    }
    const P = this.aPos.array, S = this.aSize.array, C = this.aColor.array;
    for (let i = 0; i < this.count; i++) {
      const t = this.life[i] / this.maxLife[i];
      P[i * 3] = this.pos[i * 3]; P[i * 3 + 1] = this.pos[i * 3 + 1]; P[i * 3 + 2] = this.pos[i * 3 + 2];
      S[i] = this.s0[i] + (this.s1[i] - this.s0[i]) * t;
      // 出てすぐ現れ、だんだん消える
      const fadeIn = Math.min(1, t * 8);
      for (let c = 0; c < 4; c++) {
        let v = this.c0[i * 4 + c] + (this.c1[i * 4 + c] - this.c0[i * 4 + c]) * t;
        if (c === 3) v *= fadeIn;
        C[i * 4 + c] = v;
      }
    }
    this.geo.setDrawRange(0, this.count);
    this.aPos.needsUpdate = true; this.aSize.needsUpdate = true; this.aColor.needsUpdate = true;
  }
}

const rnd = (a, b) => a + Math.random() * (b - a);

export class Effects {
  constructor(scene, world) {
    this.world = world;
    this.smoke = new Particles(900, { soft: 0.0 });
    this.fire = new Particles(900, { additive: true, soft: 0.1 });
    this.sparks = new Particles(400, { additive: true, soft: 0.5 });
    this.smoke.points.renderOrder = 2;
    this.fire.points.renderOrder = 3;
    this.sparks.points.renderOrder = 4;
    scene.add(this.smoke.points, this.fire.points, this.sparks.points);
    this.wind = [0.18, 0.05];
    this._p = { x: 0, y: 0, z: 0 };
  }
  setScale(s) {
    this.smoke.mat.uniforms.uScale.value = s;
    this.fire.mat.uniforms.uScale.value = s;
    this.sparks.mat.uniforms.uScale.value = s;
  }
  // 出現数（期待値）から粒の数を決める
  static n(rate, dt) { const x = rate * dt; return Math.floor(x) + (Math.random() < x % 1 ? 1 : 0); }

  emitBodies(dt) {
    const p = this._p;
    for (const b of this.world.bodies) {
      const big = b.length > 0 ? 1 : 0.6;
      for (let i = 0; i < b.n; i++) {
        const T = b.temp[i];
        if (T < 75 && !b.burning[i]) continue;
        b.segPos(i, p);
        const r = b.radius;
        if (b.burning[i]) {
          const f = Math.min(1, b.fuel[i] * 4);
          // 炎
          const nf = Effects.n(26 * f * big, dt);
          for (let k = 0; k < nf; k++) {
            this.fire.spawn(p.x + rnd(-r, r), p.y + rnd(0, r), p.z + rnd(-r, r),
              rnd(-0.12, 0.12), rnd(0.5, 1.1), rnd(-0.12, 0.12), rnd(0.35, 0.75) * (0.6 + 0.4 * f),
              rnd(0.16, 0.26) * big * (0.5 + 0.5 * f), 0.03,
              [1.0, 0.85, 0.45, 0.9], [0.9, 0.18, 0.04, 0.0]);
          }
          // 煙
          const ns = Effects.n(5 * f * big, dt);
          for (let k = 0; k < ns; k++) {
            const g = rnd(0.25, 0.4);
            this.smoke.spawn(p.x, p.y + 0.25, p.z, rnd(-0.1, 0.1), rnd(0.4, 0.8), rnd(-0.1, 0.1),
              rnd(2.5, 4.0), 0.15, rnd(0.7, 1.1), [g, g, g, 0.32], [0.55, 0.55, 0.55, 0.0]);
          }
          // 火の粉
          if (Math.random() < dt * 1.2 * f) {
            this.sparks.spawn(p.x, p.y + 0.05, p.z, rnd(-0.5, 0.5), rnd(1.2, 2.5), rnd(-0.5, 0.5),
              rnd(0.8, 1.8), 0.035, 0.015, [1, 0.7, 0.3, 1], [1, 0.25, 0.05, 0], 1);
          }
        } else {
          // 熱が溜まっていく様子：白っぽい細い煙が、温度とともに増える
          const heat = Math.min(1, (T - 75) / 220);
          const ns = Effects.n(1 + 22 * heat * heat, dt);
          for (let k = 0; k < ns; k++) {
            const g = 0.82 - 0.25 * heat;
            this.smoke.spawn(p.x + rnd(-r, r), p.y + r, p.z + rnd(-r, r), rnd(-0.05, 0.05), rnd(0.15, 0.35), rnd(-0.05, 0.05),
              rnd(1.2, 2.4), 0.03 + 0.05 * heat, 0.25 + 0.35 * heat, [g, g, g, 0.18 + 0.32 * heat], [0.75, 0.75, 0.75, 0]);
          }
        }
      }
    }
  }

  emitRub(dt) {
    const w = this.world;
    for (const c of w.contacts) {
      if (!c.other || c.power < 4) continue;
      const T = c.other.temp[c.seg];
      if (T < 160) continue;
      const rate = (T - 160) / 140 * 10 * Math.min(1, c.power / 20);
      const n = Effects.n(rate, dt);
      for (let k = 0; k < n; k++) {
        this.sparks.spawn(c.pos.x, c.pos.y, c.pos.z, rnd(-1.2, 1.2), rnd(0.3, 1.8), rnd(-1.2, 1.2),
          rnd(0.25, 0.6), 0.03, 0.01, [1, 0.8, 0.4, 1], [1, 0.3, 0.05, 0], 1);
      }
    }
  }

  burst(type, pos) {
    if (type === 'ignite') {
      for (let k = 0; k < 18; k++) {
        this.fire.spawn(pos.x, pos.y, pos.z, rnd(-0.6, 0.6), rnd(0.4, 1.6), rnd(-0.6, 0.6), rnd(0.3, 0.6),
          rnd(0.15, 0.3), 0.03, [1, 0.9, 0.55, 1], [1, 0.25, 0.05, 0]);
      }
      for (let k = 0; k < 14; k++) {
        this.sparks.spawn(pos.x, pos.y, pos.z, rnd(-1.5, 1.5), rnd(1, 3), rnd(-1.5, 1.5), rnd(0.5, 1.2),
          0.035, 0.012, [1, 0.85, 0.5, 1], [1, 0.3, 0.05, 0], 1);
      }
    } else if (type === 'steam') {
      for (let k = 0; k < 20; k++) {
        this.smoke.spawn(pos.x, pos.y, pos.z, rnd(-0.3, 0.3), rnd(0.6, 1.4), rnd(-0.3, 0.3), rnd(1, 2),
          0.1, 0.6, [0.97, 0.97, 0.97, 0.5], [1, 1, 1, 0]);
      }
    } else if (type === 'ash') {
      for (let k = 0; k < 26; k++) {
        const g = rnd(0.25, 0.5);
        this.smoke.spawn(pos.x + rnd(-0.3, 0.3), pos.y + 0.05, pos.z + rnd(-0.3, 0.3), rnd(-0.2, 0.2), rnd(0.1, 0.5), rnd(-0.2, 0.2),
          rnd(1, 2.2), 0.05, 0.12, [g, g, g, 0.8], [g, g, g, 0], 2);
      }
    }
  }

  update(dt) {
    const air = this.world.air;
    const [wx, wz] = this.wind;
    this.emitBodies(dt);
    this.emitRub(dt);
    this.smoke.update(dt, (i, P, V, dt, kind) => {
      const k = i * 3;
      const T = air.sample(P[k], P[k + 2]) * heightFalloff(P[k + 1]);
      if (kind === 2) { V[k + 1] -= 0.6 * dt; } // 灰は落ちる
      else V[k + 1] += (0.15 + T * 0.006) * dt;
      const d = Math.exp(-0.8 * dt);
      V[k] = (V[k] - wx) * d + wx; V[k + 2] = (V[k + 2] - wz) * d + wz;
      V[k + 1] *= Math.exp(-0.3 * dt);
    });
    this.fire.update(dt, (i, P, V, dt) => {
      const k = i * 3;
      V[k + 1] += 2.2 * dt;
      V[k] += (wx * 0.5 - V[k]) * dt * 2; V[k + 2] += (wz * 0.5 - V[k + 2]) * dt * 2;
    });
    this.sparks.update(dt, (i, P, V, dt) => {
      const k = i * 3;
      const T = air.sample(P[k], P[k + 2]) * heightFalloff(P[k + 1]);
      V[k + 1] += (-3.0 + T * 0.02) * dt;
      const d = Math.exp(-1.2 * dt);
      V[k] *= d; V[k + 2] *= d;
      const g = this.world.groundHeight(P[k], P[k + 2]);
      if (P[k + 1] < g) { P[k + 1] = g; V[k + 1] = Math.abs(V[k + 1]) * 0.3; }
    });
  }
}
