// 主人公：ただの人。法則の例外ではない。
import * as THREE from 'three';
import { AMBIENT, heightFalloff, TUNING, GRAVITY } from './physics.js';
import { terrainHeight as groundHeight, SEA_LEVEL, makeBlobShadow, STUMP } from './world.js';

// 体の大きさ（子どもくらい）。物との対比で、棒や作業台が大きく見えるように
export const BODY_SCALE = 0.75;

// ポップなトゥーン調：3段の陰影
let toonRamp = null;
function toon(color) {
  if (!toonRamp) {
    toonRamp = new THREE.DataTexture(new Uint8Array([110, 110, 110, 255, 185, 185, 185, 255, 255, 255, 255, 255]), 3, 1);
    toonRamp.minFilter = toonRamp.magFilter = THREE.NearestFilter;
    toonRamp.needsUpdate = true;
  }
  return new THREE.MeshToonMaterial({ color, gradientMap: toonRamp });
}
const BODY_COLOR = new THREE.Color('#ff8a5b');
const ARM_LEN = 0.36; // 肩から手の中心まで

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

    // 見た目：頭と胴がひとつの丸いかたまり。ニット帽、点の目、ミトンの手、丸い靴
    const g = this.group = new THREE.Group();
    this.cloth = toon(BODY_COLOR.clone());
    this.skin = toon('#ffe3cc');       // ミトン
    const hat = toon('#2ec4b6');
    const shoe = toon('#3d405b');
    const eyeMat = new THREE.MeshBasicMaterial({ color: '#1d1d24' });
    const cheekMat = new THREE.MeshBasicMaterial({ color: '#ff6b81', transparent: true, opacity: 0.55 });
    this.mats = [this.cloth, this.skin, hat, shoe, eyeMat, cheekMat];

    // 揺れたり潰れたりする上半身
    const rig = this.rig = new THREE.Group();
    rig.position.y = 0.26;
    g.add(rig);
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.52, 8, 20), this.cloth);
    body.position.y = 0.58;
    rig.add(body);
    // ニット帽とぼんぼり
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.335, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.42), hat);
    cap.position.y = 0.86;
    const brim = new THREE.Mesh(new THREE.TorusGeometry(0.29, 0.05, 8, 24), hat);
    brim.rotation.x = Math.PI / 2; brim.position.y = 0.95;
    const pom = new THREE.Mesh(new THREE.SphereGeometry(0.08, 12, 8), hat);
    pom.position.y = 1.23;
    rig.add(cap, brim, pom);
    // 顔（+z が前）
    const face = this.face = new THREE.Group();
    face.position.set(0, 0.86, 0);
    const eye = (x) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.042, 12, 8), eyeMat);
      m.position.set(x, 0, 0.3); m.scale.set(1, 1.25, 0.6);
      face.add(m); return m;
    };
    this.eyes = [eye(0.1), eye(-0.1)];
    for (const x of [0.17, -0.17]) {
      const c = new THREE.Mesh(new THREE.CircleGeometry(0.045, 12), cheekMat);
      c.position.set(x, -0.08, 0.285); c.rotation.y = x * 1.6;
      face.add(c);
    }
    rig.add(face);

    // 脚：短く、丸い靴
    const leg = (x) => {
      const p = new THREE.Group(); p.position.set(x, 0.3, 0);
      const m = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.08, 6, 12), this.cloth);
      m.position.y = -0.1; p.add(m);
      const f = new THREE.Mesh(new THREE.SphereGeometry(0.12, 14, 10), shoe);
      f.scale.set(1, 0.62, 1.3); f.position.set(0, -0.24, 0.04); p.add(f);
      g.add(p); return p;
    };
    this.legL = leg(0.14);
    this.legR = leg(-0.14);

    // 腕：短く、先にミトン
    const arm = (side) => {
      const p = new THREE.Group(); p.position.set(0.35 * side, 0.6, 0);
      const m = new THREE.Mesh(new THREE.CapsuleGeometry(0.095, 0.2, 6, 12), this.cloth);
      m.position.y = -0.15; p.add(m);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 10), this.skin);
      hand.position.y = -ARM_LEN; p.add(hand);
      rig.add(p); return { p, m, hand };
    };
    // 顔は +z。キャラの右手はローカル -x 側
    this.armL = arm(1); this.armR = arm(-1);
    this.blink = 2 + Math.random() * 3;
    g.scale.setScalar(BODY_SCALE);
    scene.add(g);
    this.shadow = makeBlobShadow();
    this.shadow.scale.set(1.0 * BODY_SCALE, 1.0 * BODY_SCALE, 1);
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
      const d = Math.hypot(dx, dz), minD = STUMP.r + 0.32 * BODY_SCALE;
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
      const d = Math.hypot(dx, dz), minD = 0.3 * BODY_SCALE + b.radius;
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

    // 見た目：よちよち揺れて、少し潰れたり伸びたりする
    const G = this.group;
    G.position.copy(this.pos);
    G.rotation.y = this.facing;
    this.time = (this.time ?? 0) + dt;
    const walk = Math.min(1, sp / 2.2);
    this.walkPhase += sp * dt * 4.2;
    const ph = this.walkPhase;
    const sw = Math.sin(ph) * walk * 0.75;
    this.legL.rotation.x = sw; this.legR.rotation.x = -sw;
    const rig = this.rig;
    rig.rotation.z = Math.sin(ph) * 0.13 * walk;                 // 左右に揺れる
    rig.rotation.x = 0.08 * walk;                                // 少し前のめり
    const breathe = Math.sin(this.time * 2.2) * 0.018 * (1 - walk);
    const squash = Math.cos(ph * 2) * 0.05 * walk + breathe;
    rig.scale.set(1 - squash * 0.6, 1 + squash, 1 - squash * 0.6);
    rig.position.y = 0.26 + Math.abs(Math.cos(ph)) * 0.05 * walk;
    this.armL.p.rotation.set(-sw * 0.9, 0, 0.35 + 0.15 * walk);

    // まばたき
    this.blink -= dt;
    const closed = this.blink < 0.12;
    for (const e of this.eyes) e.scale.y = closed ? 0.15 : 1.25;
    if (this.blink < 0) this.blink = 2.5 + Math.random() * 3;

    // 右手：持っている間は手の位置へ伸ばす
    if (hand) {
      G.updateMatrixWorld();
      const local = this._v.copy(hand).sub(G.position).applyAxisAngle(new THREE.Vector3(0, 1, 0), -this.facing).divideScalar(BODY_SCALE);
      local.y -= rig.position.y;
      const sh = this.armR.p.position;
      const dir = local.clone().sub(sh);
      const L = dir.length();
      dir.normalize();
      // 揺れの分を打ち消して、手が目標に向かうように
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
      this.armR.p.quaternion.copy(rig.quaternion.clone().invert().multiply(q));
      const s = Math.min(4.5, Math.max(0.6, L / ARM_LEN)); // ゴムのように伸びて手まで届く
      const thin = Math.max(0.55, 1 / Math.sqrt(s)); // 伸びた分だけ細く
      this.armR.m.scale.set(thin, s, thin); this.armR.m.position.y = -0.15 * s;
      this.armR.hand.position.y = -ARM_LEN * s;
    } else {
      this.armR.p.quaternion.setFromEuler(new THREE.Euler(sw * 0.9, 0, -0.35 - 0.15 * walk));
      this.armR.m.scale.set(1, 1, 1); this.armR.m.position.y = -0.15; this.armR.hand.position.y = -ARM_LEN;
    }

    // 熱で赤くなり、焦げは残る
    this.flash = Math.max(0, this.flash - dt * 2.5);
    const heatTint = Math.min(1, this.heat * 1.5 + this.flash);
    this.cloth.color.copy(BODY_COLOR).multiplyScalar(1 - 0.55 * this.scorch);
    this.cloth.emissive.setRGB(0.5 * heatTint, 0.08 * heatTint, 0);
    this.skin.emissive.setRGB(0.45 * heatTint, 0.05 * heatTint, 0);

    this.shadow.position.set(this.pos.x, g + 0.012, this.pos.z);
    this.shadow.visible = g > SEA_LEVEL;
  }
}
