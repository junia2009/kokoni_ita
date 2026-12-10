// ファンタジー物理エンジン
// 現象はすべて「材質 × 動き × 量」としきい値から生まれる。レシピは書かない。
// Three.js に依存しない（Node でも動く）ように、ベクトルは素の {x,y,z} で扱う。

export const AMBIENT = 20;      // 気温（℃）
export const IGNITE = 300;      // 燃えやすさ × 温度 がこれを超えると燃える
export const GRAVITY = 9.8;

// 誇張係数（現実の物理式に掛ける倍率）。プロトタイプで手触りを見ながら調整する。
export const TUNING = {
  frictionHeat: 36.0,   // 摩擦熱の誇張
  pressForce: 10,      // 指で押し込んだときの押し付け力（押し込み量 1.0 あたり）
  pressDepth: 0.065,   // この深さ（m）まで押し込むと押し付け力が最大
  maxRubSpeed: 6,      // 摩擦熱の計算に使う速度の上限（m/s）
  airSource: 220,      // 燃えている部分が空気を温める量
  airDecay: 1.1,       // 空気の熱が上へ抜けていく速さ
  airDiffuse: 2.2,     // 空気の熱が横に広がる速さ
  updraft: 0.012,      // 上昇気流の強さ（温度差 × 面積 / 重さ に掛ける）
  drag: 0.9,           // 空気抵抗（面積 / 重さ に掛ける）
  groundCool: 0.08,    // 地面に触れている部分が冷える速さ
  waterCool: 4.0,      // 水に浸かった部分が冷える速さ
  contactConduct: 0.8, // 触れ合った物どうしの熱の移り
  maxTemp: 950,
};

// 材質パラメータ（たたき台）
export const MATERIALS = {
  wood: {
    density: 600, flammability: 1.0, heatCap: 1.0, friction: 0.7,
    burnHeat: 700, burnRate: 0.03, airCool: 0.10, conduct: 0.5,
    color: [0.58, 0.40, 0.24],
  },
  leaf: {
    density: 300, flammability: 3.2, heatCap: 0.25, friction: 0.35,
    burnHeat: 240, burnRate: 0.35, airCool: 0.45, conduct: 0.5,
    color: [0.80, 0.63, 0.33],
  },
  stone: {
    density: 2600, flammability: 0, heatCap: 4.0, friction: 0.55,
    burnHeat: 0, burnRate: 0, airCool: 0.04, conduct: 2.0,
    color: [0.56, 0.55, 0.52],
  },
};
export const GROUND_MAT = { friction: 0.3 };
const WATER_DENSITY = 1000;

// ---------- 小さなベクトル関数 ----------
export const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z });
const set = (o, x, y, z) => { o.x = x; o.y = y; o.z = z; return o; };
const copy = (o, a) => set(o, a.x, a.y, a.z);
const sub = (o, a, b) => set(o, a.x - b.x, a.y - b.y, a.z - b.z);
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a) => Math.sqrt(dot(a, a));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// 線分どうしの最近点（Ericson）。s,t は 0..1 の位置。
const _d1 = v3(), _d2 = v3(), _r = v3();
export function closestSegSeg(p1, q1, p2, q2, c1, c2) {
  sub(_d1, q1, p1); sub(_d2, q2, p2); sub(_r, p1, p2);
  const a = dot(_d1, _d1), e = dot(_d2, _d2), f = dot(_d2, _r);
  const EPS = 1e-9;
  let s, t;
  if (a <= EPS && e <= EPS) { s = 0; t = 0; }
  else if (a <= EPS) { s = 0; t = clamp(f / e, 0, 1); }
  else {
    const c = dot(_d1, _r);
    if (e <= EPS) { t = 0; s = clamp(-c / a, 0, 1); }
    else {
      const b = dot(_d1, _d2);
      const denom = a * e - b * b;
      s = denom > EPS ? clamp((b * f - c * e) / denom, 0, 1) : 0.5;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); }
      else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); }
    }
  }
  set(c1, p1.x + _d1.x * s, p1.y + _d1.y * s, p1.z + _d1.z * s);
  set(c2, p2.x + _d2.x * t, p2.y + _d2.y * t, p2.z + _d2.z * t);
  return { s, t };
}

// ---------- 物 ----------
let nextId = 1;
export class Body {
  // shape: カプセル（length > 0）か球（length = 0）。棒は常に水平に寝かせて扱う（yaw のみ）。
  constructor({ mat, radius, length = 0, pos, yaw = 0, segs, mass, area }) {
    this.id = nextId++;
    this.matName = mat;
    this.mat = MATERIALS[mat];
    this.radius = radius;
    this.length = length;
    this.halfLen = length / 2;
    this.pos = v3(pos.x, pos.y, pos.z);
    this.vel = v3();
    this.yaw = yaw;
    this.n = segs ?? (length > 0 ? Math.max(1, Math.round(length / 0.08)) : 1);
    this.temp = new Float32Array(this.n).fill(AMBIENT);
    this.fuel = new Float32Array(this.n).fill(1);
    this.scorch = new Float32Array(this.n);
    this.burning = new Uint8Array(this.n);
    const vol = Math.PI * radius * radius * length + (4 / 3) * Math.PI * radius ** 3;
    this.mass = mass ?? vol * this.mat.density;
    this.volume = vol;
    this.area = area ?? (length > 0 ? 2 * radius * length : Math.PI * radius * radius);
    this.held = false;
    this.alive = true;
    this.onGround = false;
    this.submerged = 0;
    this.a = v3(); this.b = v3();
    this.updateEnds();
  }
  axisX() { return Math.cos(this.yaw); }
  axisZ() { return Math.sin(this.yaw); }
  updateEnds() {
    const hx = Math.cos(this.yaw) * this.halfLen, hz = Math.sin(this.yaw) * this.halfLen;
    set(this.a, this.pos.x - hx, this.pos.y, this.pos.z - hz);
    set(this.b, this.pos.x + hx, this.pos.y, this.pos.z + hz);
  }
  segIndex(t) { return Math.min(this.n - 1, Math.max(0, Math.floor(t * this.n))); }
  segPos(i, out) {
    const t = (i + 0.5) / this.n;
    return set(out,
      this.a.x + (this.b.x - this.a.x) * t,
      this.a.y + (this.b.y - this.a.y) * t,
      this.a.z + (this.b.z - this.a.z) * t);
  }
  get burningCount() { let c = 0; for (let i = 0; i < this.n; i++) c += this.burning[i]; return c; }
  get spent() { for (let i = 0; i < this.n; i++) if (this.fuel[i] > 0.02) return false; return true; }
  // 燃え尽きた部分は軽く、細くなる
  get fuelLeft() { let f = 0; for (let i = 0; i < this.n; i++) f += this.fuel[i]; return f / this.n; }
}

// ---------- 空気のグリッド（水平 2D、2.5D の割り切り） ----------
export class AirGrid {
  constructor(n = 64, cell = 0.4) {
    this.n = n; this.cell = cell;
    this.origin = -n * cell / 2;
    this.T = new Float32Array(n * n); // 気温との差
    this.tmp = new Float32Array(n * n);
  }
  toCell(x, z) {
    return [(x - this.origin) / this.cell - 0.5, (z - this.origin) / this.cell - 0.5];
  }
  sample(x, z) {
    const n = this.n;
    let [fx, fz] = this.toCell(x, z);
    fx = clamp(fx, 0, n - 1.001); fz = clamp(fz, 0, n - 1.001);
    const ix = Math.floor(fx), iz = Math.floor(fz);
    const tx = fx - ix, tz = fz - iz;
    const T = this.T, i = iz * n + ix;
    return (T[i] * (1 - tx) + T[i + 1] * tx) * (1 - tz) + (T[i + n] * (1 - tx) + T[i + n + 1] * tx) * tz;
  }
  add(x, z, amount) {
    const [fx, fz] = this.toCell(x, z);
    const ix = Math.round(fx), iz = Math.round(fz);
    if (ix < 0 || iz < 0 || ix >= this.n || iz >= this.n) return;
    this.T[iz * this.n + ix] += amount;
  }
  gradient(x, z) {
    const h = this.cell;
    return [(this.sample(x + h, z) - this.sample(x - h, z)) / (2 * h),
            (this.sample(x, z + h) - this.sample(x, z - h)) / (2 * h)];
  }
  step(dt) {
    const n = this.n, T = this.T, o = this.tmp;
    const k = Math.min(0.24, TUNING.airDiffuse * dt);
    const decay = Math.exp(-TUNING.airDecay * dt);
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const i = z * n + x;
        const c = T[i];
        const l = x > 0 ? T[i - 1] : 0, r = x < n - 1 ? T[i + 1] : 0;
        const u = z > 0 ? T[i - n] : 0, d = z < n - 1 ? T[i + n] : 0;
        o[i] = (c + k * (l + r + u + d - 4 * c)) * decay;
      }
    }
    T.set(o);
  }
}

// 高さによる空気の熱の弱まり（熱は上に昇るが、地面から離れると薄まる）
export const heightFalloff = (y) => (y <= 0 ? 1 : Math.exp(-y / 1.8));

// ---------- 世界 ----------
export class PhysicsWorld {
  constructor({ groundHeight, seaLevel = -0.2 }) {
    this.bodies = [];
    this.air = new AirGrid();
    this.groundHeight = groundHeight;
    this.seaLevel = seaLevel;
    this.events = [];          // { type: 'ignite' | 'steam' | 'ash', body, seg, pos }
    this.contacts = [];        // 手に持った物の接触（表現用）
    // 手：指に追従するただの物体の「目標位置」
    this.hand = { body: null, target: v3(), yaw: 0, grabT: 0.5, pressure: 0 };
    this.rub = { power: 0, speed: 0, pos: v3() };
    this._c1 = v3(); this._c2 = v3(); this._n = v3(); this._prev = v3(); this._tmp = v3();
  }

  add(b) { this.bodies.push(b); return b; }
  remove(b) {
    b.alive = false;
    const i = this.bodies.indexOf(b);
    if (i >= 0) this.bodies.splice(i, 1);
    if (this.hand.body === b) this.release();
  }

  grab(body, t) {
    this.release();
    this.hand.body = body;
    this.hand.grabT = t;
    body.held = true;
    body.vel = v3();
  }
  release(throwVel) {
    const b = this.hand.body;
    if (!b) return;
    b.held = false;
    if (throwVel) {
      const s = len(throwVel), max = 9;
      const k = s > max ? max / s : 1;
      set(b.vel, throwVel.x * k, throwVel.y * k, throwVel.z * k);
    }
    this.hand.body = null;
  }

  // 摩擦熱：接触面の相対速度 × 押し付け力 × 摩擦係数
  frictionHeat(b, segB, other, segO, mu, normalForce, speed, dt) {
    const s = Math.min(speed, TUNING.maxRubSpeed);
    const Q = TUNING.frictionHeat * mu * normalForce * s * dt;
    if (segB === -1) {
      for (let i = 0; i < b.n; i++) b.temp[i] += Q / b.n / b.mat.heatCap;
    } else {
      b.temp[segB] += Q / b.mat.heatCap;
    }
    if (other) other.temp[segO] += Q / other.mat.heatCap;
    return normalForce * s;
  }

  resolveHeld(b, pen, last) {
    for (let iter = 0; iter < 2; iter++) {
      // 地面
      const g = Math.max(this.groundHeight(b.a.x, b.a.z), this.groundHeight(b.b.x, b.b.z), this.groundHeight(b.pos.x, b.pos.z));
      if (b.pos.y - b.radius < g + 0.002) {
        const d = g + b.radius - b.pos.y;
        if (d > 0) { b.pos.y += d; b.updateEnds(); }
        if (last) pen.set('ground', { d: 0, other: null, n: v3(0, 1, 0) });
      }
      for (const o of this.bodies) {
        if (o === b) continue;
        const { s, t } = closestSegSeg(b.a, b.b, o.a, o.b, this._c1, this._c2);
        const n = sub(this._n, this._c1, this._c2);
        const d = len(n);
        const minD = b.radius + o.radius;
        if (d >= minD + 0.004) continue;
        if (d > 1e-6) set(n, n.x / d, n.y / d, n.z / d); else set(n, 0, 1, 0);
        if (last) pen.set(o.id, { d: 0, other: o, n: v3(n.x, n.y, n.z), s, t });
        const p = minD - d;
        if (p <= 0) continue;
        // 横から低い位置で当てたら押しのける（重い物ほど動かない）。
        // 同じ高さか上からなら、押しのけずに自分が乗り上げる
        if (Math.abs(n.y) < 0.55 && o.mass < 30 && b.pos.y < o.pos.y - 0.01) {
          const share = clamp(b.mass / (b.mass + o.mass) * 2, 0.15, 0.85);
          o.pos.x -= n.x * p * share; o.pos.z -= n.z * p * share; o.updateEnds();
          b.pos.x += n.x * p * (1 - share); b.pos.y += n.y * p * (1 - share); b.pos.z += n.z * p * (1 - share);
        } else {
          b.pos.x += n.x * p; b.pos.y += n.y * p; b.pos.z += n.z * p;
        }
        b.updateEnds();
      }
    }
  }

  stepHeld(dt) {
    const h = this.hand, b = h.body;
    this.contacts.length = 0;
    this.rub.power = 0; this.rub.speed = 0;
    if (!b) return;
    const prev = copy(this._prev, b.pos);
    b.yaw = h.yaw;
    // 掴んだ位置が手に来るように、中心の「目標」を決める
    const off = (h.grabT - 0.5) * b.length;
    const gx = h.target.x - Math.cos(b.yaw) * off, gy = h.target.y, gz = h.target.z - Math.sin(b.yaw) * off;

    // 前の位置から目標へ小刻みに動かし、そのたびに押し戻す（すり抜けない）
    const pen = new Map();
    const dx = gx - b.pos.x, dy = gy - b.pos.y, dz = gz - b.pos.z;
    const steps = Math.min(16, Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy + dz * dz) / 0.012)));
    for (let k = 0; k < steps; k++) {
      b.pos.x += dx / steps; b.pos.y += dy / steps; b.pos.z += dz / steps;
      b.updateEnds();
      this.resolveHeld(b, pen, k === steps - 1);
    }
    // 押し込み量：目標が、接触面の奥へどれだけ入り込んでいるか
    for (const rec of pen.values()) {
      rec.d = Math.max(0, (b.pos.x - gx) * rec.n.x + (b.pos.y - gy) * rec.n.y + (b.pos.z - gz) * rec.n.z);
    }

    // 速度（なめらかに）
    const inv = 1 / Math.max(dt, 1e-4);
    const rvx = (b.pos.x - prev.x) * inv, rvy = (b.pos.y - prev.y) * inv, rvz = (b.pos.z - prev.z) * inv;
    b.vel.x += (rvx - b.vel.x) * 0.6; b.vel.y += (rvy - b.vel.y) * 0.6; b.vel.z += (rvz - b.vel.z) * 0.6;

    // 接触ごとの摩擦熱
    let maxPress = 0;
    for (const [key, rec] of pen) {
      const pressure = clamp(rec.d / TUNING.pressDepth, 0, 1);
      maxPress = Math.max(maxPress, pressure);
      const o = rec.other;
      const ov = o ? o.vel : v3();
      const rx = b.vel.x - ov.x, ry = b.vel.y - ov.y, rz = b.vel.z - ov.z;
      const vn = rx * rec.n.x + ry * rec.n.y + rz * rec.n.z;
      const tx = rx - rec.n.x * vn, ty = ry - rec.n.y * vn, tz = rz - rec.n.z * vn;
      const speed = Math.sqrt(tx * tx + ty * ty + tz * tz);
      const N = TUNING.pressForce * pressure + b.mass * GRAVITY * 0.2;
      let power;
      if (key === 'ground') {
        power = this.frictionHeat(b, -1, null, 0, Math.sqrt(b.mat.friction * GROUND_MAT.friction), N, speed, dt);
        this.contacts.push({ pos: v3(b.pos.x, b.pos.y - b.radius, b.pos.z), power, other: null });
      } else {
        const mu = Math.sqrt(b.mat.friction * o.mat.friction);
        const sb = b.segIndex(rec.s), so = o.segIndex(rec.t);
        power = this.frictionHeat(b, sb, o, so, mu, N, speed, dt);
        const cp = v3(); closestSegSeg(b.a, b.b, o.a, o.b, cp, this._tmp);
        this.contacts.push({ pos: cp, power, other: o, seg: so, heldSeg: sb });
      }
      if (power > this.rub.power) {
        this.rub.power = power; this.rub.speed = speed;
        copy(this.rub.pos, this.contacts[this.contacts.length - 1].pos);
      }
    }
    h.pressure = maxPress;
  }

  stepFree(dt) {
    const sea = this.seaLevel;
    for (const b of this.bodies) {
      if (b.held) continue;
      const fuelMassK = b.matName === 'stone' ? 1 : 0.25 + 0.75 * b.fuelLeft;
      const mass = b.mass * fuelMassK;
      // 重力・上昇気流・空気抵抗
      const Tair = this.air.sample(b.pos.x, b.pos.z) * heightFalloff(b.pos.y);
      const am = b.area / mass;
      b.vel.y -= GRAVITY * dt;
      b.vel.y += TUNING.updraft * Math.max(0, Tair) * am * dt * 9.8;
      const dragK = Math.exp(-TUNING.drag * am * dt);
      b.vel.x *= dragK; b.vel.y *= dragK; b.vel.z *= dragK;
      // 浮力
      const ground = this.groundHeight(b.pos.x, b.pos.z);
      const depth = sea - (b.pos.y - b.radius);
      b.submerged = 0;
      if (depth > 0 && ground < sea) {
        const frac = clamp(depth / (2 * b.radius), 0, 1);
        b.submerged = frac;
        const density = mass / b.volume;
        b.vel.y += GRAVITY * (WATER_DENSITY / density) * frac * dt;
        const wd = Math.exp(-3 * frac * dt);
        b.vel.x *= wd; b.vel.y *= wd; b.vel.z *= wd;
      }
      b.pos.x += b.vel.x * dt; b.pos.y += b.vel.y * dt; b.pos.z += b.vel.z * dt;
      // 地面
      const g = this.groundHeight(b.pos.x, b.pos.z);
      b.onGround = false;
      if (b.pos.y - b.radius < g) {
        b.pos.y = g + b.radius;
        if (b.vel.y < 0) b.vel.y = b.vel.y < -2 ? -b.vel.y * 0.2 : 0;
        const f = Math.max(0, 1 - 7 * dt);
        b.vel.x *= f; b.vel.z *= f;
        b.onGround = true;
      }
      b.updateEnds();
    }
    // 物どうし
    const list = this.bodies;
    for (let it = 0; it < 2; it++) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const A = list[i], B = list[j];
          if (A.held && B.held) continue;
          closestSegSeg(A.a, A.b, B.a, B.b, this._c1, this._c2);
          const n = sub(this._n, this._c1, this._c2);
          const d = len(n), minD = A.radius + B.radius;
          if (d >= minD) continue;
          if (d > 1e-6) set(n, n.x / d, n.y / d, n.z / d); else set(n, 0, 1, 0);
          const p = minD - d;
          let wa, wb;
          if (A.held) { wa = 0; wb = 1; } else if (B.held) { wa = 1; wb = 0; }
          else { wa = B.mass / (A.mass + B.mass); wb = 1 - wa; }
          A.pos.x += n.x * p * wa; A.pos.y += n.y * p * wa; A.pos.z += n.z * p * wa;
          B.pos.x -= n.x * p * wb; B.pos.y -= n.y * p * wb; B.pos.z -= n.z * p * wb;
          // 上に載ったら落下速度を止める
          if (n.y > 0.5 && !A.held && A.vel.y < 0) { A.vel.y = 0; A.onGround = true; A.vel.x *= 0.9; A.vel.z *= 0.9; }
          if (n.y < -0.5 && !B.held && B.vel.y < 0) { B.vel.y = 0; B.onGround = true; B.vel.x *= 0.9; B.vel.z *= 0.9; }
          A.updateEnds(); B.updateEnds();
        }
      }
    }
    // 押し合いで地面にめり込んだら戻す
    for (const b of list) {
      if (b.held) continue;
      const g = this.groundHeight(b.pos.x, b.pos.z);
      if (b.pos.y - b.radius < g) { b.pos.y = g + b.radius; if (b.vel.y < 0) b.vel.y = 0; b.onGround = true; b.updateEnds(); }
    }
  }

  stepHeat(dt) {
    const air = this.air;
    const p = this._tmp;
    for (const b of this.bodies) {
      const m = b.mat;
      const ground = b.onGround || b.held && this.contacts.some(c => !c.other);
      for (let i = 0; i < b.n; i++) {
        b.segPos(i, p);
        const Tair = AMBIENT + air.sample(p.x, p.z) * heightFalloff(p.y);
        let T = b.temp[i];
        // 空気との熱交換
        let dT = m.airCool * (Tair - T);
        // 地面・水への放熱
        if (ground) dT += TUNING.groundCool * (AMBIENT - T);
        if (b.submerged > 0) dT += TUNING.waterCool * b.submerged * (AMBIENT - T);
        // 物の中を伝わる熱
        if (i > 0) dT += m.conduct * (b.temp[i - 1] - T);
        if (i < b.n - 1) dT += m.conduct * (b.temp[i + 1] - T);
        // 燃焼
        if (b.burning[i]) {
          const f = b.fuel[i];
          dT += m.burnHeat * Math.min(1, f * 4) / m.heatCap;
          b.fuel[i] = Math.max(0, f - m.burnRate * dt);
          air.add(p.x, p.z, TUNING.airSource * Math.min(1, f * 4) * (b.length > 0 ? 1 : 0.6) * dt);
        } else if (T > Tair + 30) {
          // 熱い物は周りの空気を少し温める
          air.add(p.x, p.z, (T - Tair) * m.airCool * m.heatCap * 0.05 * dt);
        }
        b.temp[i] = Math.min(TUNING.maxTemp, T + dT * dt);
        // 焦げ（不可逆）
        if (b.temp[i] > 170 && m.flammability > 0) {
          b.scorch[i] = Math.min(1, b.scorch[i] + (b.temp[i] - 170) * 0.004 * dt);
        }
      }
    }
    // 触れ合った物どうしの熱の移り
    const list = this.bodies;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const A = list[i], B = list[j];
        const { s, t } = closestSegSeg(A.a, A.b, B.a, B.b, this._c1, this._c2);
        const d = len(sub(this._n, this._c1, this._c2));
        if (d > A.radius + B.radius + 0.02) continue;
        const ia = A.segIndex(s), ib = B.segIndex(t);
        const q = TUNING.contactConduct * (A.temp[ia] - B.temp[ib]) * dt;
        A.temp[ia] -= q / A.mat.heatCap * 0.5;
        B.temp[ib] += q / B.mat.heatCap * 0.5;
      }
    }
    // 発火と消火（しきい値だけで決まる）
    for (const b of this.bodies) {
      const fl = b.mat.flammability;
      for (let i = 0; i < b.n; i++) {
        if (!b.burning[i]) {
          if (fl > 0 && b.fuel[i] > 0.02 && fl * b.temp[i] > IGNITE) {
            b.burning[i] = 1;
            const pos = b.segPos(i, v3());
            this.events.push({ type: 'ignite', body: b, seg: i, pos });
          }
        } else if (b.fuel[i] <= 0.02 || fl * b.temp[i] < IGNITE * 0.55) {
          b.burning[i] = 0;
          if (b.submerged > 0) this.events.push({ type: 'steam', body: b, seg: i, pos: b.segPos(i, v3()) });
        }
      }
    }
  }

  step(dt) {
    dt = Math.min(dt, 1 / 30);
    this.stepHeld(dt);
    this.stepFree(dt);
    this.stepHeat(dt);
    this.air.step(dt);
    // 燃え尽きて冷えた物は崩れて消える
    for (const b of [...this.bodies]) {
      if (b.mat.flammability > 0 && b.spent && b.burningCount === 0) {
        let maxT = 0; for (let i = 0; i < b.n; i++) maxT = Math.max(maxT, b.temp[i]);
        if (maxT < 260) {
          this.events.push({ type: 'ash', body: b, pos: v3(b.pos.x, b.pos.y, b.pos.z) });
          this.remove(b);
        }
      }
    }
  }
}
