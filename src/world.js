// 島・海・空と、物の見た目
import * as THREE from 'three';
import { AMBIENT } from './physics.js';

export const SEA_LEVEL = -0.2;

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// 島の形：中央は平ら、岸はゆるやかに海へ下る
export function shoreRadius(x, z) {
  const a = Math.atan2(z, x);
  return 10 + 0.9 * Math.sin(a * 3 + 0.4) + 0.5 * Math.sin(a * 5 + 1.3) + 0.3 * Math.sin(a * 9);
}
// 島の地形だけの高さ（人が歩く面）
export function terrainHeight(x, z) {
  const r = Math.hypot(x, z);
  const R = shoreRadius(x, z);
  const dune = 0.18 * Math.sin(x * 0.55 + 1) * Math.sin(z * 0.47) * smooth(4, 7, r);
  const land = dune + 0.1 * (1 - smooth(R - 3, R, r));
  const drop = smooth(R - 2.2, R + 2.5, r);
  return land * (1 - drop) - 1.8 * drop;
}

// 切り株：腰の高さの作業台。物が載る「地面」の一部として扱う
export const STUMP = { x: 1.0, z: 1.2, r: 0.3, h: 0.55 };
export function groundHeight(x, z) {
  const t = terrainHeight(x, z);
  if (Math.hypot(x - STUMP.x, z - STUMP.z) < STUMP.r) return terrainHeight(STUMP.x, STUMP.z) + STUMP.h;
  return t;
}

const SKY_TOP = new THREE.Color('#86aacb');
const SKY_HORIZON = new THREE.Color('#efd9bd');

export function buildEnvironment(scene) {
  scene.fog = new THREE.Fog(SKY_HORIZON, 25, 430);
  scene.background = SKY_HORIZON;

  // 空
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(900, 24, 12),
    new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: SKY_TOP }, horizon: { value: SKY_HORIZON } },
      vertexShader: `varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
      fragmentShader: `uniform vec3 top; uniform vec3 horizon; varying vec3 vP;
        void main(){ float h = clamp(vP.y, 0., 1.); vec3 c = mix(horizon, top, pow(h, 0.55));
        float sun = pow(max(0., dot(normalize(vP), normalize(vec3(-0.5,0.25,-0.8)))), 60.);
        gl_FragColor = vec4(c + vec3(1.,0.85,0.6)*sun*0.6, 1.); }`,
    }));
  sky.renderOrder = -1;
  scene.add(sky);

  // 光
  scene.add(new THREE.HemisphereLight('#dfeeff', '#c9b48e', 1.6));
  const sun = new THREE.DirectionalLight('#ffe6c4', 1.9);
  sun.position.set(-20, 18, -30);
  scene.add(sun);

  // 地面
  const g = new THREE.PlaneGeometry(36, 36, 72, 72).toNonIndexed();
  g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position;
  const col = new Float32Array(pos.count * 3);
  const sand = new THREE.Color('#e2cfa6'), wet = new THREE.Color('#b9a27c'), under = new THREE.Color('#a8a284');
  const grass = new THREE.Color('#a9b77a');
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const y = terrainHeight(x, z);
    pos.setY(i, y);
  }
  // 三角形ごとに色を揃えてローポリらしく
  for (let i = 0; i < pos.count; i += 3) {
    const y = (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3;
    const x = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
    const z = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
    const r = Math.hypot(x, z);
    if (y < SEA_LEVEL - 0.15) c.copy(under);
    else if (y < SEA_LEVEL + 0.12) c.copy(wet);
    else c.copy(sand);
    const patch = Math.sin(x * 0.8) * Math.sin(z * 0.9 + 2) + Math.sin(x * 0.3 + z * 0.4);
    if (r > 3.5 && r < shoreRadius(x, z) - 2.5 && patch > 0.7) c.lerp(grass, 0.7);
    const j = 0.97 + Math.random() * 0.06;
    for (let k = 0; k < 3; k++) col.set([c.r * j, c.g * j, c.b * j], (i + k) * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  const ground = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  scene.add(ground);

  // 海
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(1200, 1200, 160, 160), new THREE.ShaderMaterial({
    transparent: true,
    uniforms: {
      uTime: { value: 0 },
      uFogColor: { value: SKY_HORIZON }, uFogNear: { value: 25 }, uFogFar: { value: 430 },
      uSun: { value: new THREE.Vector3(-0.5, 0.45, -0.75).normalize() },
      uSky: { value: SKY_TOP },
    },
    vertexShader: /* glsl */`
      uniform float uTime;
      varying vec3 vW; varying vec3 vN; varying float vDepth;
      float wave(vec2 p, vec2 d, float f, float s, float a, out vec2 g) {
        float ph = dot(p, d) * f + uTime * s;
        g = d * f * a * cos(ph);
        return a * sin(ph);
      }
      void main() {
        vec3 p = position.xzy; p.z = -p.z; // 平面を XZ に
        vec2 xz = vec2(position.x, -position.y);
        vec2 g1, g2, g3;
        float h = wave(xz, normalize(vec2(1., .3)), .35, 1.1, .05, g1)
                + wave(xz, normalize(vec2(-.4, 1.)), .6, 1.7, .03, g2)
                + wave(xz, normalize(vec2(.7, -.7)), 1.3, 2.3, .012, g3);
        vec2 g = g1 + g2 + g3;
        vec3 w = vec3(xz.x, ${SEA_LEVEL.toFixed(2)} + h, xz.y);
        vN = normalize(vec3(-g.x, 1., -g.y));
        vW = w;
        vec4 mv = viewMatrix * vec4(w, 1.);
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uFogColor; uniform float uFogNear; uniform float uFogFar;
      uniform vec3 uSun; uniform vec3 uSky;
      varying vec3 vW; varying vec3 vN; varying float vDepth;
      float shore(vec2 p) {
        float a = atan(p.y, p.x);
        return 10. + .9 * sin(a * 3. + .4) + .5 * sin(a * 5. + 1.3) + .3 * sin(a * 9.);
      }
      void main() {
        float r = length(vW.xz);
        float d = r - shore(vW.xz);
        float shallow = 1. - smoothstep(-1.5, 7., d);
        vec3 deep = vec3(.16, .38, .52), mid = vec3(.25, .58, .64), shal = vec3(.55, .80, .76);
        vec3 c = mix(deep, mid, smoothstep(0., 1., shallow * 1.4));
        c = mix(c, shal, smoothstep(.55, 1., shallow));
        vec3 V = normalize(cameraPosition - vW);
        float fres = pow(1. - max(0., dot(V, vN)), 4.);
        c = mix(c, uSky * 1.05, fres * .55);
        float diff = .75 + .35 * max(0., dot(vN, uSun));
        c *= diff;
        float spec = pow(max(0., dot(reflect(-uSun, vN), V)), 90.);
        c += vec3(1., .9, .75) * spec * .7;
        // 波打ち際の白
        float foam = smoothstep(.35, 0., abs(d + .2 + .12 * sin(r * 3. + vW.x)));
        c = mix(c, vec3(.97, .96, .92), foam * .55);
        float alpha = mix(.92, .55, smoothstep(.6, 1., shallow));
        float fog = smoothstep(uFogNear, uFogFar, vDepth);
        gl_FragColor = vec4(mix(c, uFogColor, fog), mix(alpha, 1., fog));
      }`,
  }));
  sea.renderOrder = 1;
  scene.add(sea);

  // 水平線の向こうの島
  const farMat = new THREE.MeshLambertMaterial({ color: '#8d9a87', flatShading: true });
  const far = [[-60, -330, 42, 16], [140, -380, 30, 10], [-250, -300, 26, 8]];
  for (const [x, z, r, h] of far) {
    const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 7, 1), farMat);
    m.position.set(x, h / 2 - 3, z);
    m.scale.z = 0.6;
    scene.add(m);
  }

  // 飾り：木、岩、草
  const deco = new THREE.Group();
  const trunkMat = new THREE.MeshLambertMaterial({ color: '#8a6a4a', flatShading: true });
  const leafMat = new THREE.MeshLambertMaterial({ color: '#7d9a5b', flatShading: true });
  const rockMat = new THREE.MeshLambertMaterial({ color: '#9b978d', flatShading: true });
  const grassMat = new THREE.MeshLambertMaterial({ color: '#99a866', flatShading: true });
  const tree = (x, z, s) => {
    const t = new THREE.Group();
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.09 * s, 0.16 * s, 3 * s, 5), trunkMat);
    trunk.position.y = 1.5 * s; trunk.rotation.z = 0.12;
    t.add(trunk);
    for (let i = 0; i < 3; i++) {
      const cnp = new THREE.Mesh(new THREE.IcosahedronGeometry((0.9 - i * 0.18) * s, 0), leafMat);
      cnp.position.set(0.25 * s + Math.cos(i * 2.1) * 0.35 * s, (3.0 + i * 0.35) * s, Math.sin(i * 2.1) * 0.35 * s);
      t.add(cnp);
    }
    t.position.set(x, terrainHeight(x, z), z);
    deco.add(t);
  };
  tree(-5.5, -3.5, 1.1); tree(-6.5, -1.2, 0.8); tree(4.5, -6, 1.0);
  const rocks = [[3.6, 3.2, 0.5], [4.1, 2.6, 0.3], [-3.5, 4.8, 0.4], [6.8, -1, 0.6], [-1, -7.5, 0.45]];
  for (const [x, z, s] of rocks) {
    const m = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), rockMat);
    m.position.set(x, terrainHeight(x, z) + s * 0.35, z);
    m.rotation.set(Math.random(), Math.random() * 6, Math.random());
    m.scale.y = 0.7;
    deco.add(m);
  }
  for (let i = 0; i < 60; i++) {
    const a = Math.random() * Math.PI * 2, r = 3.5 + Math.random() * 5;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (r > shoreRadius(x, z) - 2) continue;
    const m = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.3 + Math.random() * 0.25, 3), grassMat);
    m.position.set(x, terrainHeight(x, z) + 0.12, z);
    m.rotation.set((Math.random() - 0.5) * 0.4, Math.random() * 6, (Math.random() - 0.5) * 0.4);
    deco.add(m);
  }
  scene.add(deco);

  // 切り株
  const stump = new THREE.Group();
  const sb = terrainHeight(STUMP.x, STUMP.z);
  const bark = new THREE.Mesh(new THREE.CylinderGeometry(STUMP.r, STUMP.r * 1.18, STUMP.h + 0.1, 8), trunkMat);
  bark.position.y = sb + (STUMP.h - 0.1) / 2;
  const top = new THREE.Mesh(new THREE.CylinderGeometry(STUMP.r * 0.97, STUMP.r * 0.97, 0.02, 8),
    new THREE.MeshLambertMaterial({ color: '#c9a37a', flatShading: true }));
  top.position.y = sb + STUMP.h - 0.005;
  const ring = new THREE.Mesh(new THREE.RingGeometry(STUMP.r * 0.45, STUMP.r * 0.52, 8),
    new THREE.MeshBasicMaterial({ color: '#a9825c' }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = sb + STUMP.h + 0.007;
  stump.add(bark, top, ring);
  stump.position.set(STUMP.x, 0, STUMP.z);
  scene.add(stump);

  return { sea, update(t) { sea.material.uniforms.uTime.value = t; } };
}

// ---------- 影（丸い影を地面に落とす） ----------
let shadowTex = null;
function getShadowTex() {
  if (shadowTex) return shadowTex;
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(32, 32, 2, 32, 32, 31);
  g.addColorStop(0, 'rgba(60,45,30,0.55)'); g.addColorStop(1, 'rgba(60,45,30,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  shadowTex = new THREE.CanvasTexture(c);
  return shadowTex;
}
export function makeBlobShadow() {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({
    map: getShadowTex(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
  }));
  m.rotation.x = -Math.PI / 2;
  m.renderOrder = 0;
  return m;
}

// ---------- 物の見た目 ----------
// 温度の色：熱が溜まると赤く光り、燃えるとオレンジに
function glowColor(T, burning, out) {
  const g = Math.min(1, Math.max(0, (T - 200) / 650));
  let r = 1.6 * g, gg = 0.5 * g * g + 0.04 * g, b = 0.1 * g * g * g;
  if (burning) { r += 0.25; gg += 0.08; }
  out[0] = r; out[1] = gg; out[2] = b;
  return out;
}

const CHAR = [0.09, 0.07, 0.06], ASH = [0.52, 0.5, 0.47];

// Lambert に頂点ごとの発光を足す
function glowMaterial() {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aGlow;\nvarying vec3 vGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = aGlow;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vGlow;');
  };
  return m;
}
const sharedGlowMat = glowMaterial();

export class BodyView {
  constructor(body, scene) {
    this.body = body;
    let geo;
    if (body.length > 0) {
      geo = new THREE.CylinderGeometry(body.radius, body.radius * 0.92, body.length, 6, body.n * 2, false);
      geo.rotateZ(-Math.PI / 2);
    } else if (body.matName === 'leaf') {
      geo = new THREE.CircleGeometry(body.radius, 5);
      geo.rotateX(-Math.PI / 2);
      geo.scale(1.3, 1, 0.7);
      geo.translate(0, -body.radius * 0.55, 0);
    } else {
      geo = new THREE.DodecahedronGeometry(body.radius, 0);
      geo.scale(1, 0.75, 1);
    }
    geo = geo.index ? geo.toNonIndexed() : geo;
    geo.computeVertexNormals();
    const n = geo.attributes.position.count;
    this.base = Float32Array.from(geo.attributes.position.array);
    // 各頂点が物のどこ（0..1）にあるか
    this.tParam = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      this.tParam[i] = body.length > 0 ? Math.min(1, Math.max(0, this.base[i * 3] / body.length + 0.5)) : 0.5;
    }
    this.jitter = new Float32Array(n).map(() => 0.93 + Math.random() * 0.1);
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute('aGlow', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    this.mesh = new THREE.Mesh(geo, body.matName === 'leaf' ? glowMaterialDouble() : sharedGlowMat);
    this.mesh.rotation.order = 'YXZ';
    if (body.matName === 'leaf') { this.tilt = (Math.random() - 0.5) * 0.5; this.spin = Math.random() * 6; }
    scene.add(this.mesh);
    this.shadow = makeBlobShadow();
    scene.add(this.shadow);
    this._g = [0, 0, 0];
    this.update(0);
  }
  dispose(scene) {
    scene.remove(this.mesh); scene.remove(this.shadow);
    this.mesh.geometry.dispose(); this.shadow.geometry.dispose();
  }
  update(time) {
    const b = this.body;
    const m = this.mesh;
    m.position.set(b.pos.x, b.pos.y, b.pos.z);
    if (b.length > 0) m.rotation.set(0, -b.yaw, 0);
    else if (b.matName === 'leaf') m.rotation.set(this.tilt, this.spin + b.yaw, 0);
    const geo = m.geometry;
    const P = geo.attributes.position.array, C = geo.attributes.color.array, G = geo.attributes.aGlow.array;
    const base = b.mat.color;
    const n = this.tParam.length;
    for (let i = 0; i < n; i++) {
      // 部分ごとの温度・燃料をなめらかに補間
      const ft = this.tParam[i] * b.n - 0.5;
      const i0 = Math.max(0, Math.min(b.n - 1, Math.floor(ft)));
      const i1 = Math.min(b.n - 1, i0 + 1);
      const w = Math.max(0, Math.min(1, ft - i0));
      const T = b.temp[i0] * (1 - w) + b.temp[i1] * w;
      const fuel = b.fuel[i0] * (1 - w) + b.fuel[i1] * w;
      const sc = b.scorch[i0] * (1 - w) + b.scorch[i1] * w;
      const burning = b.burning[i0] || b.burning[i1];
      const ash = b.mat.flammability > 0 ? Math.min(1, Math.max(0, (0.55 - fuel) / 0.55)) : 0;
      const j = this.jitter[i];
      for (let k = 0; k < 3; k++) {
        let v = base[k] + (CHAR[k] - base[k]) * sc;
        v = v + (ASH[k] - v) * ash;
        C[i * 3 + k] = v * j;
      }
      glowColor(T, burning, this._g);
      const flick = burning ? 0.8 + 0.4 * Math.sin(time * 23 + i * 1.7) * Math.sin(time * 7 + i) : 1;
      G[i * 3] = this._g[0] * flick; G[i * 3 + 1] = this._g[1] * flick; G[i * 3 + 2] = this._g[2] * flick;
      // 燃えた分だけ細くなる
      if (b.length > 0) {
        const s = b.mat.flammability > 0 ? 0.4 + 0.6 * fuel : 1;
        P[i * 3] = this.base[i * 3];
        P[i * 3 + 1] = this.base[i * 3 + 1] * s;
        P[i * 3 + 2] = this.base[i * 3 + 2] * s;
      } else if (b.matName === 'leaf') {
        const s = 0.3 + 0.7 * fuel;
        P[i * 3] = this.base[i * 3] * s; P[i * 3 + 1] = this.base[i * 3 + 1]; P[i * 3 + 2] = this.base[i * 3 + 2] * s;
      }
    }
    geo.attributes.color.needsUpdate = true;
    geo.attributes.aGlow.needsUpdate = true;
    if (b.mat.flammability > 0) geo.attributes.position.needsUpdate = true;

    // 影
    const gh = groundHeight(b.pos.x, b.pos.z);
    const sh = this.shadow;
    const hgt = Math.max(0, b.pos.y - gh);
    // 持っている物の影は濃く：奥行きの手がかりになる
    const fade = b.held ? 1 : Math.max(0, 1 - hgt / 2.5);
    sh.visible = fade > 0.02 && b.submerged === 0 && b.matName !== 'leaf';
    sh.position.set(b.pos.x, gh + 0.012, b.pos.z);
    sh.rotation.set(-Math.PI / 2, 0, -b.yaw);
    const spread = b.held ? hgt * 0.1 : hgt * 0.3;
    sh.scale.set(b.length + b.radius * 4 + spread, b.radius * (b.held ? 3 : 4) + spread, 1);
    sh.material.opacity = b.held ? 1.6 : fade;
  }
}

let leafMat = null;
function glowMaterialDouble() {
  if (!leafMat) { leafMat = glowMaterial(); leafMat.side = THREE.DoubleSide; }
  return leafMat;
}

export { AMBIENT };
