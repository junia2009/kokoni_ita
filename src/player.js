// 主人公：ただの人。法則の例外ではない。
import * as THREE from 'three';
import { AMBIENT, heightFalloff, TUNING, GRAVITY } from './physics.js';
import { terrainHeight as groundHeight, SEA_LEVEL, makeBlobShadow, STUMP } from './world.js';

// 体の大きさ（子どもくらい）。物との対比で、棒や作業台が大きく見えるように
export const BODY_SCALE = 0.75;

const lam = (c) => new THREE.MeshLambertMaterial({ color: c, flatShading: true });

export class Player {
  constructor(scene, world) {
    this.world = world;
    this.pos = new THREE.Vector3(0, 0, 2.6);
    this.vel = new THREE.Vector3();
    this.vy = 0;
    this.facing = Math.PI;      // +z が顔の向き
    this.walkPhase = 0;
    this.heat = 0;              // 体に溜まった熱
    this.scorch = 0;            // 服の焦げ（残る）
    this.recoil = 0;            // 熱さから身を引いている時間
    this.recoilDir = new THREE.Vector2();
    this.flash = 0;
    this.area = 0.6; this.mass = 45;

    const g = this.group = new THREE.Group();
    this.cloth = lam('#ece4d4');
    this.skin = lam('#eac6a5');
    const hair = lam('#4a3a2e');
    const pants = lam('#8c7a64');
    this.mats = [this.cloth, this.skin, hair, pants];

    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 0.55, 6), this.cloth);
    torso.position.y = 0.98;
    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.16, 1), this.skin);
    head.position.y = 1.42;
    const hairM = new THREE.Mesh(new THREE.IcosahedronGeometry(0.17, 1), hair);
    hairM.position.set(0, 1.46, -0.03); hairM.scale.set(1, 0.85, 1);
    g.add(torso, head, hairM);

    const leg = () => {
      const p = new THREE.Group(); p.position.y = 0.72;
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.7, 0.13), pants);
      m.position.y = -0.36; p.add(m); g.add(p); return p;
    };
    this.legL = leg(); this.legL.position.x = 0.08;
    this.legR = leg(); this.legR.position.x = -0.08;

    const arm = (side) => {
      const p = new THREE.Group(); p.position.set(0.22 * side, 1.2, 0);
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.5, 0.09), this.cloth);
      m.position.y = -0.25; p.add(m);
      const hand = new THREE.Mesh(new THREE.IcosahedronGeometry(0.055, 0), this.skin);
      hand.position.y = -0.52; p.add(hand);
      g.add(p); return { p, m, hand };
    };
    // 顔は +z。キャラの右手はローカル -x 側
    this.armL = arm(1); this.armR = arm(-1);
    g.scale.setScalar(BODY_SCALE);
    scene.add(g);
    this.shadow = makeBlobShadow();
    this.shadow.scale.set(0.8 * BODY_SCALE, 0.8 * BODY_SCALE, 1);
    scene.add(this.shadow);
    this._v = new THREE.Vector3(); this._q = new THREE.Quaternion();
  }

  // 熱い空気の中にいると熱が溜まり、限界で身を引く
  updateHeat(dt, sound) {
    const air = this.world.air;
    const d = air.sample(this.pos.x, this.pos.z) * heightFalloff(0.5);
    if (d > 60) this.heat += (d - 60) * 0.012 * dt;
    else this.heat = Math.max(0, this.heat - 0.6 * dt);
    if (this.heat > 0.5 && this.recoil <= 0) {
      const [gx, gz] = air.gradient(this.pos.x, this.pos.z);
      const l = Math.hypot(gx, gz) || 1;
      this.recoilDir.set(-gx / l, -gz / l);
      this.recoil = 0.35;
      this.heat = 0.2;
      this.scorch = Math.min(1, this.scorch + 0.12);
      this.flash = 1;
      sound?.ouch();
    }
    // 上昇気流も等しく受ける（人は重く面積が小さいので、ふつうの焚き火では浮かない）
    const up = TUNING.updraft * Math.max(0, d) * (this.area / this.mass) * GRAVITY;
    return up;
  }

  // 手元を見るときは体を半透明にする
  setFade(a) {
    if (Math.abs(a - (this.fade ?? 1)) < 0.005) return;
    this.fade = a;
    for (const m of this.mats) {
      const t = a < 0.99;
      if (m.transparent !== t) { m.transparent = t; m.needsUpdate = true; }
      m.opacity = a;
      m.depthWrite = !t;
    }
  }

  ouch(sound, awayX = 0, awayZ = 0) {
    this.flash = 1;
    this.scorch = Math.min(1, this.scorch + 0.05);
    if (awayX || awayZ) { this.recoilDir.set(awayX, awayZ).normalize(); this.recoil = 0.25; }
    sound?.ouch();
  }

  update(dt, move, camYaw, hand, sound) {
    const fx = -Math.sin(camYaw), fz = -Math.cos(camYaw);
    const rx = Math.cos(camYaw), rz = -Math.sin(camYaw);
    let wx = fx * move.y + rx * move.x, wz = fz * move.y + rz * move.x;
    const speed = hand ? 1.9 : 3.0;
    let tvx = wx * speed, tvz = wz * speed;
    if (this.recoil > 0) {
      this.recoil -= dt;
      tvx = this.recoilDir.x * 3.5; tvz = this.recoilDir.y * 3.5;
    }
    const k = 1 - Math.exp(-12 * dt);
    this.vel.x += (tvx - this.vel.x) * k;
    this.vel.z += (tvz - this.vel.z) * k;

    const nx = this.pos.x + this.vel.x * dt, nz = this.pos.z + this.vel.z * dt;
    const gNext = groundHeight(nx, nz);
    // 深い海には入れない（いまは）
    if (gNext > SEA_LEVEL - 0.55) { this.pos.x = nx; this.pos.z = nz; }
    else { this.vel.x *= 0.2; this.vel.z *= 0.2; }

    // 切り株にはぶつかる
    {
      const dx = this.pos.x - STUMP.x, dz = this.pos.z - STUMP.z;
      const d = Math.hypot(dx, dz), minD = STUMP.r + 0.25 * BODY_SCALE;
      if (d < minD && d > 1e-5) { this.pos.x = STUMP.x + dx / d * minD; this.pos.z = STUMP.z + dz / d * minD; }
    }

    const up = this.updateHeat(dt, sound);
    const g = groundHeight(this.pos.x, this.pos.z);
    this.vy += (up - GRAVITY) * dt;
    this.pos.y += this.vy * dt;
    if (this.pos.y < g) { this.pos.y = g; this.vy = 0; }

    // 足元の物を押しのける
    for (const b of this.world.bodies) {
      if (b.held || b.pos.y > this.pos.y + 0.5) continue;
      const ax = b.b.x - b.a.x, az = b.b.z - b.a.z;
      const L2 = ax * ax + az * az;
      let t = L2 > 1e-6 ? ((this.pos.x - b.a.x) * ax + (this.pos.z - b.a.z) * az) / L2 : 0;
      t = Math.max(0, Math.min(1, t));
      const cx = b.a.x + ax * t, cz = b.a.z + az * t;
      let dx = cx - this.pos.x, dz = cz - this.pos.z;
      const d = Math.hypot(dx, dz), minD = 0.22 * BODY_SCALE + b.radius;
      if (d < minD && d > 1e-5) {
        const p = minD - d;
        b.pos.x += dx / d * p; b.pos.z += dz / d * p;
        b.vel.x += dx / d * 0.5; b.vel.z += dz / d * 0.5;
        b.updateEnds();
      }
    }

    // 向き
    const sp = Math.hypot(this.vel.x, this.vel.z);
    let target = this.facing;
    if (hand) target = camYaw + Math.PI;
    else if (sp > 0.2 && this.recoil <= 0) target = Math.atan2(this.vel.x, this.vel.z);
    let dA = ((target - this.facing + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    this.facing += dA * (1 - Math.exp(-10 * dt));

    // 見た目
    const G = this.group;
    G.position.copy(this.pos);
    G.rotation.y = this.facing;
    this.walkPhase += sp * dt * 3.2;
    const sw = Math.sin(this.walkPhase) * Math.min(1, sp / 2) * 0.6;
    this.legL.rotation.x = sw; this.legR.rotation.x = -sw;
    this.armL.p.rotation.set(-sw * 0.8, 0, -0.08);
    G.position.y += Math.abs(Math.cos(this.walkPhase)) * Math.min(1, sp / 2) * 0.04 * BODY_SCALE;

    // 右手：持っている間は手の位置へ伸ばす
    if (hand) {
      G.updateMatrixWorld();
      const local = this._v.copy(hand).sub(G.position).applyAxisAngle(new THREE.Vector3(0, 1, 0), -this.facing).divideScalar(BODY_SCALE);
      const sh = this.armR.p.position;
      const dir = local.clone().sub(sh);
      const L = dir.length();
      dir.normalize();
      this.armR.p.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
      const s = Math.min(1.5, Math.max(0.6, L / 0.52));
      this.armR.m.scale.y = s; this.armR.m.position.y = -0.25 * s;
      this.armR.hand.position.y = -0.52 * s;
    } else {
      this.armR.p.quaternion.setFromEuler(new THREE.Euler(sw * 0.8, 0, 0.08));
      this.armR.m.scale.y = 1; this.armR.m.position.y = -0.25; this.armR.hand.position.y = -0.52;
    }

    // 熱で赤くなり、焦げは残る
    this.flash = Math.max(0, this.flash - dt * 2.5);
    const heatTint = Math.min(1, this.heat * 1.5 + this.flash);
    this.cloth.color.setRGB(0.925, 0.894, 0.831).multiplyScalar(1 - 0.55 * this.scorch);
    this.cloth.emissive.setRGB(0.5 * heatTint, 0.08 * heatTint, 0);
    this.skin.emissive.setRGB(0.45 * heatTint, 0.05 * heatTint, 0);

    this.shadow.position.set(this.pos.x, g + 0.012, this.pos.z);
    this.shadow.visible = g > SEA_LEVEL;
  }
}
