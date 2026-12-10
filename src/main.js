// ここに、いた。 — 最初のプロトタイプ：指で棒をこすって、火をつける
import * as THREE from 'three';
import { PhysicsWorld, Body, v3, closestSegSeg } from './physics.js';
import { buildEnvironment, BodyView, groundHeight, SEA_LEVEL } from './world.js';
import { Effects } from './fx.js';
import { Sound } from './audio.js';
import { Input } from './input.js';
import { Player } from './player.js';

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

stick(0.15, 1.5, 1.35);
stick(-0.55, 1.25, 0.25);
// 少し離れたところにも枝や枯れ葉、石
stick(-3.6, -1.8, 2.2, 0.9);
stick(-4.4, -2.6, 0.7, 0.7);
stick(2.6, -2.2, 1.9, 1.0);
for (let i = 0; i < 9; i++) {
  const x = 0.75 + (Math.random() - 0.5) * 0.35, z = 1.15 + (Math.random() - 0.5) * 0.35;
  addBody({ mat: 'leaf', radius: 0.045, pos: v3(x, groundHeight(x, z) + 0.05 + i * 0.01, z), yaw: Math.random() * 6, mass: 0.003, area: 0.012 });
}
addBody({ mat: 'stone', radius: 0.11, pos: v3(1.4, 0.1, 1.9) });
addBody({ mat: 'stone', radius: 0.09, pos: v3(-1.3, 0.1, 0.6) });

// ---------- カメラ ----------
const cam = { yaw: 0, yawTarget: 0, pitch: 0.32, pitchTarget: 0.32, dist: 3.6, pivot: new THREE.Vector3(0, 1.2, 2.6), holdBlend: 0 };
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
  // 持っている間は、真後ろのまま手元へ寄って少し見下ろす（体は半透明にして手元を隠さない）
  const pivotTarget = player.pos.clone()
    .add(new THREE.Vector3(0, 1.15 - 0.85 * hb, 0))
    .addScaledVector(f, hand.depth * hb);
  cam.pivot.lerp(pivotTarget, 1 - Math.exp(-8 * dt));
  const pitch = cam.pitch * (1 - hb) + 1.08 * hb;
  const dist = cam.dist * (1 - hb) + 2.4 * hb;
  const p = cam.pivot.clone()
    .addScaledVector(f, -dist * Math.cos(pitch))
    .add(new THREE.Vector3(0, dist * Math.sin(pitch), 0));
  const gmin = Math.max(groundHeight(p.x, p.z), SEA_LEVEL) + 0.25;
  if (p.y < gmin) p.y = gmin;
  camera.position.copy(p);
  camera.lookAt(cam.pivot);
  player.setFade(1 - 0.6 * hb);
}

// ---------- 手 ----------
// 手は指に追従するただの物体。キャラの前にある「カメラと向き合う面」の上を動く。
const HAND_DIST = 0.7;
const hand = { body: null, x: 0, y: 0.5, depth: HAND_DIST, blend: 1, start: new THREE.Vector3(), yawOff: 0, yawFrom: 0, pos: new THREE.Vector3() };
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
  hand.x = THREE.MathUtils.clamp(rel.dot(right()), -0.7, 0.7);
  hand.y = THREE.MathUtils.clamp(p.y - player.pos.y + 0.05, -0.1, 1.7);
  hand.start.set(p.x, p.y, p.z);
  hand.blend = 0;
  hand.depth = HAND_DIST;
  const r = right();
  hand.yawOff = (Math.cos(b.yaw) * r.x + Math.sin(b.yaw) * r.z) >= 0 ? 0 : Math.PI;
  hand.yawFrom = b.yaw;
}
function dropHand(throwIt = true) {
  if (!hand.body) return;
  world.release(throwIt ? hand.body.vel : null);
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
      // 画面上の指の移動量を、手のある面の上の距離に換算する
      const d = camera.position.distanceTo(hand.pos) || 2.5;
      const perPx = 2 * d * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / view.h;
      const k = perPx * (touchInput ? 1.5 : 1.0);
      hand.x = THREE.MathUtils.clamp(hand.x + dx * k, -0.75, 0.75);
      hand.y = THREE.MathUtils.clamp(hand.y - dy * k, -0.15, 1.7);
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

function updateHand(dt) {
  const b = hand.body;
  if (!b) return null;
  const f = forward(), r = right();
  // 手が地面より下に行きすぎないように（押し込める深さには限りがある）
  if (hand.blend >= 1) assistDepth(b, f, r, dt);
  const base = player.pos.clone().addScaledVector(f, hand.depth).addScaledVector(r, hand.x);
  base.y = 0;
  const gy = groundHeight(base.x, base.z) - player.pos.y;
  if (hand.y < gy - 0.15) hand.y = gy - 0.15;
  const target = base.add(new THREE.Vector3(0, player.pos.y + hand.y, 0));
  hand.blend = Math.min(1, hand.blend + dt / 0.22);
  const e = hand.blend * hand.blend * (3 - 2 * hand.blend);
  hand.pos.copy(hand.start).lerp(target, e);
  world.hand.target.x = hand.pos.x; world.hand.target.y = hand.pos.y; world.hand.target.z = hand.pos.z;
  const yawTo = -cam.yaw + hand.yawOff;
  let dA = ((yawTo - hand.yawFrom + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  world.hand.yaw = hand.yawFrom + dA * e;
  return hand.pos;
}

// 手を下ろしている間は、真下あたりにある物の奥行きへ手をそっと寄せる。
// 指は 2D なので奥行きを合わせにくい。合わせる手間だけを肩代わりし、こするのはプレイヤー。
const _c1 = v3(), _c2 = v3(), _a = v3(), _b = v3(), _oa = v3(), _ob = v3();
function assistDepth(b, f, r, dt) {
  if (hand.y > 0.45) return;
  // こすっている最中は奥行きを動かさない（熱が一点に溜まるように）
  if (world.contacts.some(c => c.other)) return;
  let best = null;
  const flat = (o, p) => { o.x = p.x; o.y = 0; o.z = p.z; return o; };
  flat(_a, b.a); flat(_b, b.b);
  for (const o of world.bodies) {
    // 寄せる先は棒や石のように重さのある物だけ（枯れ葉には寄せない）
    if (o === b || o.submerged > 0.5 || o.mass < 0.1) continue;
    closestSegSeg(_a, _b, flat(_oa, o.a), flat(_ob, o.b), _c1, _c2);
    const dx = _c2.x - _c1.x, dz = _c2.z - _c1.z;
    const side = Math.abs(dx * r.x + dz * r.z);
    const d = dx * f.x + dz * f.z;
    if (side > 0.06 || Math.abs(d) > 0.45) continue;
    if (!best || Math.abs(d) < Math.abs(best)) best = d;
  }
  if (best === null) return;
  const target = THREE.MathUtils.clamp(hand.depth + best, 0.35, 1.25);
  hand.depth += (target - hand.depth) * (1 - Math.exp(-7 * dt));
}

// 持っている所が熱すぎたら、思わず手を放す
function checkHandBurn() {
  const b = hand.body;
  if (!b || hand.blend < 1) return;
  const i = b.segIndex(world.hand.grabT);
  if (b.temp[i] > 150 || b.burning[i]) {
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

  const move = started ? input.read() : { x: 0, y: 0 };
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
    (el.requestFullscreen?.() ?? Promise.resolve())
      .then(() => screen.orientation?.lock?.('landscape'))
      .catch(() => {});
  }
});

// 開発用
window.__game = { world, player, cam, hand, grab, dropHand, pick, camera, fx, THREE,
  start() { started = true; title.classList.add('gone'); } };
