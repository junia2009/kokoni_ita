// ここに、いた。 — 最初のプロトタイプ：指で棒をこすって、火をつける
import * as THREE from 'three';
import { PhysicsWorld, Body, v3, closestSegSeg } from './physics.js';
import { buildEnvironment, BodyView, groundHeight, SEA_LEVEL, STUMP } from './world.js';
import { Effects } from './fx.js';
import { Sound } from './audio.js';
import { Input } from './input.js';
import { Player, BODY_SCALE } from './player.js';

const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, 1, 0.05, 1500);
const env = buildEnvironment(scene);

const world = new PhysicsWorld({ groundHeight, seaLevel: SEA_LEVEL });
const fx = new Effects(scene, world);
const sound = new Sound();
const player = new Player(scene, world);

// 焚き火の明かり
const fireLight = new THREE.PointLight('#ff8a3a', 0, 9, 1.6);
scene.add(fireLight);

// ---------- 物を置く ----------
const views = new Map();
function addBody(opts) {
  const b = world.add(new Body(opts));
  views.set(b.id, new BodyView(b, scene));
  return b;
}
const stick = (x, z, yaw, length = 0.8) =>
  addBody({ mat: 'wood', radius: 0.035, length, pos: v3(x, groundHeight(x, z) + 0.035, z), yaw });

// 切り株（作業台）の上に、誰かが置いていった棒が1本。もう1本は足元に
const stumpTop = groundHeight(STUMP.x, STUMP.z);
addBody({ mat: 'wood', radius: 0.035, length: 0.56, pos: v3(STUMP.x + 0.05, stumpTop + 0.035, STUMP.z), yaw: Math.PI / 2 + 0.15 });
stick(-0.4, 1.9, 0.2);
// 少し離れたところにも枝や枯れ葉、石
stick(-3.6, -1.8, 2.2, 0.9);
stick(-4.4, -2.6, 0.7, 0.7);
stick(2.6, -2.2, 1.9, 1.0);
for (let i = 0; i < 9; i++) {
  const x = 0.35 + (Math.random() - 0.5) * 0.3, z = 1.55 + (Math.random() - 0.5) * 0.3;
  addBody({ mat: 'leaf', radius: 0.045, pos: v3(x, groundHeight(x, z) + 0.05 + i * 0.01, z), yaw: Math.random() * 6, mass: 0.003, area: 0.012 });
}
addBody({ mat: 'stone', radius: 0.11, pos: v3(1.4, 0.1, 1.9) });
addBody({ mat: 'stone', radius: 0.09, pos: v3(-1.3, 0.1, 0.6) });

// ---------- カメラ ----------
const cam = { yaw: 0, yawTarget: 0, pitch: 0.32, pitchTarget: 0.32, dist: 2.9, pivot: new THREE.Vector3(0, 1.2, 2.6), holdBlend: 0, handSmooth: new THREE.Vector3() };
const forward = () => new THREE.Vector3(-Math.sin(cam.yaw), 0, -Math.cos(cam.yaw));
const right = () => new THREE.Vector3(Math.cos(cam.yaw), 0, -Math.sin(cam.yaw));

function updateCamera(dt) {
  // 指の動きをそのまま当てず、少しなめらかに追う
  const k = 1 - Math.exp(-16 * dt);
  if (!hand.body) {
    cam.yaw += (cam.yawTarget - cam.yaw) * k;
    cam.pitch += (cam.pitchTarget - cam.pitch) * k;
  }
  const holding = !!hand.body;
  // 持った・放したときの視点の変化は、ゆっくり
  cam.holdBlend += ((holding ? 1 : 0) - cam.holdBlend) * (1 - Math.exp(-2.5 * dt));
  const hb = cam.holdBlend * cam.holdBlend * (3 - 2 * cam.holdBlend);
  const f = forward();
  // 持っている間は、真後ろのまま手元へ寄って見下ろす（体は半透明にして手元を隠さない）。
  // 手が作業台の上にあれば、そのぶん視点も上がって前を向く
  // 手の位置をゆっくり追う（こする往復で視点が揺れないように）。
  // カメラは手の真後ろに来るので、体の横で作業すれば体に隠れない
  if (holding) cam.handSmooth.lerp(hand.pos, 1 - Math.exp(-1.8 * dt));
  // 縦画面では少し先を見て、キャラを画面の下寄りに置く（行く先が見えるように）
  const pivotTarget = player.pos.clone().add(new THREE.Vector3(0, 1.15 * BODY_SCALE, 0)).addScaledVector(f, view.portrait ? 1.2 : 0).lerp(cam.handSmooth.clone().add(new THREE.Vector3(0, 0.1, 0)), hb);
  cam.pivot.lerp(pivotTarget, 1 - Math.exp(-8 * dt));
  const pitch = cam.pitch * (1 - hb) + 0.8 * hb;
  const far = view.portrait ? 1.15 : 1;
  const dist = (cam.dist * (1 - hb) + 1.6 * hb) * far;
  const p = cam.pivot.clone()
    .addScaledVector(f, -dist * Math.cos(pitch))
    .add(new THREE.Vector3(0, dist * Math.sin(pitch), 0));
  const gmin = Math.max(groundHeight(p.x, p.z), SEA_LEVEL) + 0.25;
  if (p.y < gmin) p.y = gmin;
  camera.position.copy(p);
  camera.lookAt(cam.pivot);
  player.setFade(1 - 0.8 * hb);
}

// ---------- 手 ----------
// 手は指に追従するただの物体。キャラの前の「地面と平行な面」の上を動く（指の上下＝奥と手前）。
// 高さは決めない。持った物は下にある物に載り、自分の重さで押し付けられる。
const HOLD_PRESS = 0.05; // 重さで沈み込む深さ（押し付け力の誇張）
// 指を上へ動かし続けると、手は奥へ伸び、伸びきったら上がる（腕を前に伸ばしてから上げる弧）
const REACH = 0.95;     // 手が届く奥行き
const LIFT_MAX = 1.25;  // 伸びきってから上げられる高さ
const hand = { body: null, x: 0, z: 0.7, y: 0.5, blend: 1, start: new THREE.Vector3(), yawOff: 0, yawFrom: 0, pos: new THREE.Vector3() };
let pointerMode = 'none'; // 'hand' | 'camera' | 'none'
let touchInput = false;

const raycaster = new THREE.Raycaster();
function pick(sx, sy) {
  const rect = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(((sx - rect.left) / rect.width) * 2 - 1, -((sy - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const o = raycaster.ray.origin, d = raycaster.ray.direction;
  const far = v3(o.x + d.x * 30, o.y + d.y * 30, o.z + d.z * 30);
  const c1 = v3(), c2 = v3();
  let best = null, bestScore = Infinity;
  for (const b of world.bodies) {
    const reach = Math.hypot(b.pos.x - player.pos.x, b.pos.z - player.pos.z);
    if (reach > 2.4 || b.submerged > 0.5) continue;
    const { t, s } = closestSegSeg(o, far, b.a, b.b, c1, c2);
    const miss = Math.hypot(c1.x - c2.x, c1.y - c2.y, c1.z - c2.z);
    const tol = b.radius + (touchInput ? 0.24 : 0.14);
    if (miss > tol) continue;
    const score = miss + t * 30 * 0.02;
    if (score < bestScore) { bestScore = score; best = { body: b, t: s }; }
  }
  return best;
}

function grab(b, t) {
  world.grab(b, t);
  hand.body = b;
  const p = v3(); b.segPos(b.segIndex(t), p);
  const rel = new THREE.Vector3(p.x - player.pos.x, 0, p.z - player.pos.z);
  hand.x = THREE.MathUtils.clamp(rel.dot(right()), -0.8, 0.8);
  hand.z = THREE.MathUtils.clamp(rel.dot(forward()), 0.3, REACH);
  hand.y = p.y;
  hand.start.set(p.x, p.y, p.z);
  hand.blend = 0;
  cam.handSmooth.set(player.pos.x, player.pos.y + 0.6, player.pos.z).lerp(new THREE.Vector3(p.x, p.y, p.z), 0.5);
  const r = right();
  hand.yawOff = (Math.cos(b.yaw) * r.x + Math.sin(b.yaw) * r.z) >= 0 ? 0 : Math.PI;
  hand.yawFrom = b.yaw;
}
function dropHand(throwIt = true) {
  if (!hand.body) return;
  let v = null;
  if (throwIt) {
    // 速く動かしながら離すと、少し上向きに飛んでいく
    v = { ...hand.body.vel };
    const hs = Math.hypot(v.x, v.z);
    if (hs > 1.5) v.y = Math.max(v.y, hs * 0.35);
  }
  world.release(v);
  hand.body = null;
}

let started = false;
const input = new Input(canvas, {
  onDown(x, y, { cameraOnly, touch }) {
    touchInput = touch;
    if (!started) return;
    if (!cameraOnly) {
      const hit = pick(x, y);
      if (hit) { grab(hit.body, hit.t); pointerMode = 'hand'; return; }
    }
    pointerMode = 'camera';
  },
  onMove(dx, dy) {
    if (pointerMode === 'hand' && hand.body) {
      // 指の移動量を、地面と平行な面の上の距離に換算する。
      // スマホの狭い画面でも届くように、画面の大きさに対して大きめに動かす
      hand.x = THREE.MathUtils.clamp(hand.x + dx * 2.3 / view.w, -0.8, 0.8);
      // 手前〜奥は 1.4、上げ下げはそれより大きめに
      const k = (hand.z > REACH || (hand.z >= REACH && dy < 0)) ? 2.2 : 1.4;
      hand.z = THREE.MathUtils.clamp(hand.z - dy * k / view.h, 0.3, REACH + LIFT_MAX);
    } else if (pointerMode === 'camera') {
      // 画面の大きさに合わせる：横いっぱいなぞると約半周
      const s = Math.min(view.w, view.h * 2);
      cam.yawTarget -= dx / s * 3.2;
      cam.pitchTarget = THREE.MathUtils.clamp(cam.pitchTarget + dy / view.h * 1.4, -0.05, 1.0);
    }
  },
  onUp() {
    if (pointerMode === 'hand') dropHand(true);
    pointerMode = 'none';
  },
});

// 持った物を (x, z) に置いたとき、下にある物の上で落ち着く高さ
const _c1 = v3(), _c2 = v3(), _a = v3(), _b = v3(), _oa = v3(), _ob = v3();
function restHeight(b, hx, hz, yaw) {
  const off = (world.hand.grabT - 0.5) * b.length;
  const cx = hx - Math.cos(yaw) * off, cz = hz - Math.sin(yaw) * off;
  const ax = Math.cos(yaw) * b.halfLen, az = Math.sin(yaw) * b.halfLen;
  _a.x = cx - ax; _a.y = 0; _a.z = cz - az;
  _b.x = cx + ax; _b.y = 0; _b.z = cz + az;
  // 地面（切り株も含む）
  let g = -Infinity;
  for (let i = 0; i <= 4; i++) {
    const t = i / 4;
    g = Math.max(g, groundHeight(_a.x + (_b.x - _a.x) * t, _a.z + (_b.z - _a.z) * t));
  }
  let top = g + b.radius - HOLD_PRESS;
  // ほかの物（軽すぎる枯れ葉には載らず、押しのける）
  for (const o of world.bodies) {
    if (o === b || o.mass < 0.05 || o.submerged > 0.5) continue;
    _oa.x = o.a.x; _oa.y = 0; _oa.z = o.a.z;
    _ob.x = o.b.x; _ob.y = 0; _ob.z = o.b.z;
    closestSegSeg(_a, _b, _oa, _ob, _c1, _c2);
    const d = Math.hypot(_c1.x - _c2.x, _c1.z - _c2.z);
    const R = b.radius + o.radius;
    let h;
    if (d < R * 0.7) h = o.pos.y + Math.sqrt(R * R - d * d) - HOLD_PRESS; // 真上：載って押し付ける
    else if (d < R + 0.08) h = o.pos.y + R + 0.01;                       // 縁：少し浮かせて乗り越える
    else continue;
    top = Math.max(top, h);
  }
  return top;
}

function updateHand(dt) {
  const b = hand.body;
  if (!b) return null;
  const f = forward(), r = right();
  const depth = Math.min(hand.z, REACH), lift = Math.max(0, hand.z - REACH);
  const base = player.pos.clone().addScaledVector(f, depth).addScaledVector(r, hand.x);
  const yawTo = -cam.yaw + hand.yawOff;
  hand.blend = Math.min(1, hand.blend + dt / 0.22);
  const e = hand.blend * hand.blend * (3 - 2 * hand.blend);
  let dA = ((yawTo - hand.yawFrom + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  world.hand.yaw = hand.yawFrom + dA * e;
  // 高さ：上がるときはすぐ、下がるときはゆっくり（物の上を引きずらず、乗り越える）
  const rest = restHeight(b, base.x, base.z, world.hand.yaw) + (lift > 0 ? HOLD_PRESS + lift : 0);
  if (rest > hand.y) hand.y += (rest - hand.y) * Math.min(1, dt * 30);
  else hand.y = Math.max(rest, hand.y - 2.5 * dt);
  base.y = hand.y;
  hand.pos.copy(hand.start).lerp(base, e);
  world.hand.target.x = hand.pos.x; world.hand.target.y = hand.pos.y; world.hand.target.z = hand.pos.z;
  return hand.pos;
}

// 持っている所が熱すぎたら、思わず手を放す
function checkHandBurn() {
  const b = hand.body;
  if (!b || hand.blend < 1) return;
  const i = b.segIndex(world.hand.grabT);
  if (b.temp[i] > 190 || b.burning[i]) {
    dropHand(false);
    pointerMode = 'none';
    const f = forward();
    player.ouch(sound, -f.x, -f.z);
  }
}

// ---------- ループ ----------
// 画面の大きさ：スマホではアドレスバーの出し入れで変わるのに resize が来ないことがある。
// そこで毎フレーム、実際に表示されているキャンバスの大きさを測って合わせる。
const view = { w: 0, h: 0 };
function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (w === view.w && h === view.h) return;
  if (!w || !h) return;
  view.w = w; view.h = h;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  // 縦画面は横が狭いので、視野を広げて見える範囲を保つ
  const portrait = w < h;
  camera.fov = portrait ? 75 : 55;
  view.portrait = portrait;
  camera.updateProjectionMatrix();
  fx.setScale(renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))));
}
window.addEventListener('resize', resize);
window.visualViewport?.addEventListener('resize', resize);
resize();

const clock = new THREE.Clock();
let time = 0;
const lightPos = new THREE.Vector3();
function frame() {
  resize();
  const dt = Math.min(clock.getDelta(), 1 / 20);
  time += dt;

  let move = started ? input.read() : { x: 0, y: 0 };
  if (hand.body) {
    // 持っている間は右手がふさがるので、左の左右で体ごと向きを変える（前後はそのまま歩く）
    cam.yaw -= move.x * 1.9 * dt;
    cam.yawTarget = cam.yaw;
    move = { x: 0, y: move.y };
  }
  const handPos = updateHand(dt);
  player.update(dt, move, cam.yaw, handPos, started ? sound : null);
  updateHand(0);
  world.step(dt);
  checkHandBurn();

  for (const e of world.events) {
    fx.burst(e.type, e.pos);
    if (e.type === 'ignite') sound.whoomp();
    if (e.type === 'steam') sound.hiss(0.35);
  }
  world.events.length = 0;

  // 消えた物の見た目を片付ける
  for (const [id, v] of views) {
    if (!v.body.alive) { v.dispose(scene); views.delete(id); }
    else v.update(time);
  }

  // 熱と炎の量（音と明かり）
  let heat = 0, fire = 0;
  lightPos.set(0, 0, 0);
  for (const b of world.bodies) {
    for (let i = 0; i < b.n; i++) {
      if (b.temp[i] > 120 && !b.burning[i]) heat += Math.min(1, (b.temp[i] - 120) / 300);
      if (b.burning[i]) {
        const w = Math.min(1, b.fuel[i] * 4) * (b.length > 0 ? 1 : 0.5);
        fire += w;
        const p = b.segPos(i, v3());
        lightPos.x += p.x * w; lightPos.y += p.y * w; lightPos.z += p.z * w;
      }
    }
  }
  if (fire > 0) {
    lightPos.divideScalar(fire);
    fireLight.position.set(lightPos.x, lightPos.y + 0.35, lightPos.z);
  }
  const flick = 0.85 + 0.15 * Math.sin(time * 17) * Math.sin(time * 5.3);
  fireLight.intensity = Math.min(5, fire * 0.5) * flick;
  sound.update(dt, { rubPower: world.rub.power, rubSpeed: world.rub.speed, heat: Math.min(1, heat), fire });

  fx.update(dt);
  env.update(time);
  updateCamera(dt);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------- はじまり ----------
const title = document.getElementById('title');
title.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  if (started) return;
  started = true;
  sound.init();
  title.classList.add('gone');
  if (e.pointerType === 'touch') {
    const el = document.documentElement;
    // 縦でも横でも遊べる。向きは固定しない
    el.requestFullscreen?.().catch(() => {});
  }
});

// 開発用
window.__game = { world, player, cam, hand, grab, dropHand, pick, camera, fx, THREE,
  start() { started = true; title.classList.add('gone'); } };
