// petal.js —— petal-poem 的引擎库：只给能力，不给画面。
// 每条片自己写 film.js：搭世界、写物理、排事件。这里的东西都是"词汇"，不是镜头。
// 约定：颜色一律按 sRGB 十六进制原样输出（关掉了色彩管理），同一个 t 永远画出同一帧。
import * as THREE from './three.module.js';
import {Line2} from './lines/Line2.js';
import {LineGeometry} from './lines/LineGeometry.js';
import {LineMaterial} from './lines/LineMaterial.js';
THREE.ColorManagement.enabled = false;

// ---------------------------------------------------------------- 小工具
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, k) => a + (b - a) * k;
export const smooth = (a, b, x) => { const k = clamp((x - a) / (b - a)); return k * k * (3 - 2 * k); };
export const ease = {
  out3: k => 1 - Math.pow(1 - clamp(k), 3),
  in2: k => clamp(k) ** 2,
  inOut: k => { k = clamp(k); return k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; },
};
/** 有种子的随机数（mulberry32）：同一个种子永远给出同一串数 */
export function rng(seed = 1) {
  let s = seed >>> 0;
  const f = () => { s = s + 0x6D2B79F5 >>> 0; let t = s; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  f.range = (a, b) => a + (b - a) * f(); f.pick = arr => arr[Math.floor(f() * arr.length)];
  f.gauss = () => { let u = 0, v = 0; while (!u) u = f(); while (!v) v = f(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  return f;
}
export const hex = h => { const c = new THREE.Color(h); return [c.r, c.g, c.b]; };

/** 阻尼弹簧的阶跃响应：t0 时刻从 from 被"推"向 to。zeta<1 会过冲再回来，zeta>=1 不过冲。
 *  门被冲开、枝甩进来这类"开过头再回"的动作用它，参数有物理意义，不用手调关键帧。 */
export function spring(t, {t0 = 0, from = 0, to = 1, freq = 2, zeta = 0.5, v0 = 0}) {
  if (t <= t0) return from;
  const x = t - t0, w = 2 * Math.PI * freq, d = to - from;
  if (zeta < 1) { const wd = w * Math.sqrt(1 - zeta * zeta);
    return to - Math.exp(-zeta * w * x) * (d * Math.cos(wd * x) + ((zeta * w * d - v0) / wd) * Math.sin(wd * x)); }
  return to - (d + (w * d - v0) * x) * Math.exp(-w * x);
}

/** 平滑噪声（确定的），给风加不规则：noise3(x,y,z) ∈ [-1,1] */
export function noise3(x, y, z) {
  const h = (i, j, k) => { let n = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(k, 1440662683); n = Math.imul(n ^ n >>> 13, 1274126177); return ((n ^ n >>> 16) >>> 0) / 2147483648 - 1; };
  const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z), u = x - fx, v = y - fy, w = z - fz;
  const s = k => k * k * (3 - 2 * k), su = s(u), sv = s(v), sw = s(w);
  const L = (a, b, k) => a + (b - a) * k;
  return L(L(L(h(fx, fy, fz), h(fx + 1, fy, fz), su), L(h(fx, fy + 1, fz), h(fx + 1, fy + 1, fz), su), sv),
           L(L(h(fx, fy, fz + 1), h(fx + 1, fy, fz + 1), su), L(h(fx, fy + 1, fz + 1), h(fx + 1, fy + 1, fz + 1), su), sv), sw);
}

// ---------------------------------------------------------------- 确定的物理：固定步长 + 存档点
/** sim.at(t) 返回第 t 秒的状态。从最近的存档点往前算，所以随便跳到哪一秒都是同一个结果。
 *  init() 返回状态对象（里面放 Float32Array 之类）；step(state, t, dt) 原地推进一步。 */
export class Sim {
  constructor({init, step, dt = 1 / 120, every = 0.25}) {
    this.init = init; this.step = step; this.dt = dt; this.every = every;
    this.saves = new Map(); this.saves.set(0, init());
  }
  at(t) {
    const n = Math.max(0, Math.round(t / this.dt)), per = Math.round(this.every / this.dt);
    let k = Math.floor(n / per) * per; while (!this.saves.has(k)) k -= per;
    let s = structuredClone(this.saves.get(k));
    for (let i = k; i < n; i++) {
      this.step(s, i * this.dt, this.dt);
      if ((i + 1) % per === 0 && !this.saves.has(i + 1)) this.saves.set(i + 1, structuredClone(s));
    }
    return s;
  }
}

// ---------------------------------------------------------------- 舞台
/** 一块画布 + 场景 + 相机。persp：{fov, pos, lookAt}；ortho：true 时用像素坐标的正交相机（左上角为原点，y 向下）。 */
export function stage({bg = '#ffffff', fov = 40, pos = [0, 2, 8], lookAt = [0, 1, 0], ortho = false, near = 0.05, far = 200} = {}) {
  const W = innerWidth, H = innerHeight;
  const renderer = new THREE.WebGLRenderer({antialias: true, preserveDrawingBuffer: true, alpha: false});
  renderer.setPixelRatio(1); renderer.setSize(W, H); renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setClearColor(bg, 1); document.body.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  let camera;
  if (ortho) { camera = new THREE.OrthographicCamera(0, W, 0, -H, -1000, 1000); camera.position.set(0, 0, 10); }
  else { camera = new THREE.PerspectiveCamera(fov, W / H, near, far); camera.position.set(...pos); camera.lookAt(...lookAt); }
  return {renderer, scene, camera, W, H, render: () => renderer.render(scene, camera)};
}
/** 正交舞台里用的像素坐标：x 向右，y 向下（three 的 y 向上，这里换一下号） */
export const px = (x, y, z = 0) => new THREE.Vector3(x, -y, z);

// ---------------------------------------------------------------- 花的贴图（程序画，不用图片）
// 贴图的颜色通道是"部位"：红 = 花瓣，绿 = 花心，蓝 = 光晕；透明度 = 覆盖。上色在着色器里按每朵花的颜色做。
function canvasTex(size, draw) {
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d'); draw(g, size);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = 4; t.needsUpdate = true; return t;
}
/** 一朵从正上方看的花头：一圈花瓣 + 花心。petals 片数、petalW 花瓣宽（相对长度）、center 花心半径（相对整朵）、seed 让每张贴图的花瓣长短不齐 */
export function flowerTexture({petals = 13, petalW = 0.42, center = 0.2, rows = 1, seed = 7, size = 256, halo = 0} = {}) {
  const R = rng(seed);
  return canvasTex(size, (g, S) => {
    const cx = S / 2, inner = halo ? 0.36 : 0.48;              // 有光晕时花只占中间，外面留给光晕
    if (halo) { const gr = g.createRadialGradient(cx, cx, 0, cx, cx, S / 2);
      gr.addColorStop(0, 'rgba(0,0,255,0.9)'); gr.addColorStop(0.35, 'rgba(0,0,255,0.35)'); gr.addColorStop(1, 'rgba(0,0,255,0)');
      g.fillStyle = gr; g.fillRect(0, 0, S, S); }
    g.fillStyle = '#ff0000';
    for (let row = 0; row < rows; row++) {
      const n = petals - row * 2, len = S * inner * (1 - row * 0.28), off = R() * Math.PI;
      for (let i = 0; i < n; i++) {
        const a = off + i / n * Math.PI * 2 + R.range(-0.08, 0.08), l = len * R.range(0.86, 1.0);
        g.save(); g.translate(cx, cx); g.rotate(a); g.beginPath();
        g.ellipse(l * 0.52, 0, l * 0.5, l * petalW * 0.5 * Math.PI / n * 2.2, 0, 0, Math.PI * 2); g.fill(); g.restore();
      }
    }
    if (center > 0) { g.fillStyle = '#00ff00'; g.beginPath(); g.arc(cx, cx, S * inner * center, 0, Math.PI * 2); g.fill(); }
  });
}

// ---------------------------------------------------------------- 一大批花（一次画完）
const VS = /* glsl */`
  attribute vec3 iPos; attribute vec4 iQuat; attribute float iScale; attribute vec3 iColor; attribute vec3 iCenter;
  attribute float iAlpha; attribute float iBlur;
  varying vec2 vUv; varying vec3 vColor; varying vec3 vCenter; varying float vAlpha; varying float vBlur;
  uniform float uFace;   // 1 = 永远正对镜头（贴片），0 = 按四元数在空间里转
  vec3 rot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
  void main() {
    vUv = uv; vColor = iColor; vCenter = iCenter; vAlpha = iAlpha; vBlur = iBlur;
    vec3 local = vec3(position.xy * iScale, 0.0);
    vec4 mv;
    if (uFace > 0.5) { mv = modelViewMatrix * vec4(iPos, 1.0); mv.xy += (rot(iQuat, local)).xy; }
    else mv = modelViewMatrix * vec4(iPos + rot(iQuat, local), 1.0);
    gl_Position = projectionMatrix * mv;
  }`;
const FS = /* glsl */`
  uniform sampler2D map; uniform vec3 uHalo; uniform float uGlow;
  varying vec2 vUv; varying vec3 vColor; varying vec3 vCenter; varying float vAlpha; varying float vBlur;
  void main() {
    vec4 t = texture2D(map, vUv, vBlur * 4.5);
    float s = t.r + t.g + t.b + 1e-4;
    vec3 col = (t.r * vColor + t.g * vCenter + t.b * uHalo) / s;
    float a = t.a * (t.r + t.g + t.b * uGlow) / s * vAlpha * (1.0 - 0.45 * vBlur);
    if (a < 0.01) discard;
    gl_FragColor = vec4(col, a);
  }`;
/** 一批花：InstancedBufferGeometry 的方片，每朵有位置、朝向（四元数）、大小、花瓣色、花心色、透明度、模糊（景深）。
 *  face=true 时方片永远正对镜头（像贴纸，只在屏幕里转）；false 时在空间里翻转（侧过来变成细椭圆）。
 *  每帧：按远近排好序再 set（远的先画），然后 commit()。 */
export class Flowers {
  constructor({count, map, glow = 0, halo = '#ffffff', face = false, depthWrite = false, blending = THREE.NormalBlending}) {
    const g = new THREE.InstancedBufferGeometry(); const base = new THREE.PlaneGeometry(1, 1);
    g.index = base.index; g.attributes.position = base.attributes.position; g.attributes.uv = base.attributes.uv;
    const A = (n, k) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(count * k), k); a.setUsage(THREE.DynamicDrawUsage); g.setAttribute(n, a); return a; };
    this.a = {pos: A('iPos', 3), quat: A('iQuat', 4), scale: A('iScale', 1), color: A('iColor', 3), center: A('iCenter', 3), alpha: A('iAlpha', 1), blur: A('iBlur', 1)};
    g.instanceCount = 0; this.count = count; this.n = 0;
    this.material = new THREE.ShaderMaterial({vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite, depthTest: true, blending, side: THREE.DoubleSide,
      uniforms: {map: {value: map}, uHalo: {value: new THREE.Color(halo)}, uGlow: {value: glow}, uFace: {value: face ? 1 : 0}}});
    this.mesh = new THREE.Mesh(g, this.material); this.mesh.frustumCulled = false; this.geometry = g;
  }
  begin() { this.n = 0; }
  /** p:[x,y,z]，q:[x,y,z,w]，s 直径，c/cc:[r,g,b] 花瓣色/花心色，alpha 0–1，blur 0–1 */
  add(p, q, s, c, cc, alpha = 1, blur = 0) {
    const i = this.n++; if (i >= this.count) return; const a = this.a;
    a.pos.array.set(p, i * 3); a.quat.array.set(q, i * 4); a.scale.array[i] = s; a.color.array.set(c, i * 3); a.center.array.set(cc, i * 3);
    a.alpha.array[i] = alpha; a.blur.array[i] = blur;
  }
  commit() { this.geometry.instanceCount = Math.min(this.n, this.count); for (const k in this.a) this.a[k].needsUpdate = true; }
}
/** 四元数小工具：绕轴转、从欧拉角来 */
export const quat = {
  axis: (ax, ay, az, ang) => { const l = Math.hypot(ax, ay, az) || 1, s = Math.sin(ang / 2); return [ax / l * s, ay / l * s, az / l * s, Math.cos(ang / 2)]; },
  mul: (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
                  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]],
  flat: yaw => quat.mul(quat.axis(0, 1, 0, yaw), quat.axis(1, 0, 0, -Math.PI / 2)),   // 平躺在地上（花面朝上），yaw 是在地上转的角度
  slerp: (a, b, k) => { let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]; const bb = d < 0 ? b.map(v => -v) : b; d = Math.abs(d);
    if (d > 0.9995) { const r = a.map((v, i) => v + (bb[i] - v) * k); const l = Math.hypot(...r); return r.map(v => v / l); }
    const th = Math.acos(d), s = Math.sin(th); return a.map((v, i) => (v * Math.sin((1 - k) * th) + bb[i] * Math.sin(k * th)) / s); },
};

// ---------------------------------------------------------------- 字：一行等宽字，做成贴图，可以放在任何表面上
/** 把几行字画进一张透明贴图。返回 {texture, canvas, w, h, emPx, advancePx}：w/h 是贴图像素，按 emPx 字号排。 */
export function textTexture(lines, {font = 'Cour', emPx = 64, color = '#A0CAE5', lineGap = 1.8, pad = 0.5, indents = [], bold = 0} = {}) {
  const c = document.createElement('canvas'), g = c.getContext('2d'); g.font = `${emPx}px ${font}`;
  const adv = g.measureText('M').width, w = Math.ceil(Math.max(...lines.map((l, i) => g.measureText(l).width + (indents[i] || 0) * adv)) + pad * 2 * emPx);
  const h = Math.ceil(emPx * (lineGap * (lines.length - 1) + 1.4) + pad * 2 * emPx);
  c.width = w; c.height = h; g.font = `${emPx}px ${font}`; g.fillStyle = color; g.textBaseline = 'alphabetic';
  // bold：笔画加粗多少（占字号的比例，0.03 左右）。字躺在地上被压扁、缩小后，等宽体的细笔画会发虚，加一点粗就稳了
  if (bold) { g.strokeStyle = color; g.lineWidth = bold * emPx; g.lineJoin = 'round'; }
  lines.forEach((l, i) => { const x = pad * emPx + (indents[i] || 0) * adv, y = pad * emPx + emPx * 1.0 + i * emPx * lineGap; g.fillText(l, x, y); if (bold) g.strokeText(l, x, y); });
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.anisotropy = 8; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.needsUpdate = true;
  return {texture: t, canvas: c, w, h, emPx, advancePx: adv, padPx: pad * emPx, baselinePx: pad * emPx + emPx};
}
/** 把字平放在地面（y=0）上：第一行基线的左端放在 at=[x,z]，沿 +x 方向读，字头朝 -z（朝里），emWorld 是世界里的字号 */
export function floorText(tt, {at = [0, 0], emWorld = 0.14, angle = 0, y = 0.001} = {}) {
  const k = emWorld / tt.emPx, geo = new THREE.PlaneGeometry(tt.w * k, tt.h * k);
  const mat = new THREE.MeshBasicMaterial({map: tt.texture, transparent: true, depthWrite: false});
  const m = new THREE.Mesh(geo, mat); m.rotation.set(-Math.PI / 2, 0, -angle);
  // 平面中心 = 基线左端 + 半宽 - 左边距，往"字头"方向挪 (半高 - 基线到顶)
  const cx = tt.w * k / 2 - tt.padPx * k, cz = -(tt.h * k / 2 - tt.baselinePx * k);
  const ca = Math.cos(angle), sa = Math.sin(angle);
  m.position.set(at[0] + cx * ca - cz * sa, y, at[1] + cx * sa + cz * ca); m.renderOrder = -1; return m;
}

// ---------------------------------------------------------------- 线稿
/** 一串 3D 点连成的细线（1px）。loop=true 首尾相接。 */
export function polyline(points, {color = '#5BA4D8', loop = false, opacity = 1} = {}) {
  const g = new THREE.BufferGeometry().setFromPoints(points.map(p => new THREE.Vector3(...p)));
  const m = new THREE.LineBasicMaterial({color, transparent: opacity < 1, opacity});
  return loop ? new THREE.LineLoop(g, m) : new THREE.Line(g, m);
}
/** 有宽度的线（像素宽，不随远近变粗细）：线稿的主力。points 是 3D 点，loop 首尾相接。 */
export function fatLine(points, {color = '#5BA4D8', width = 2, loop = false, opacity = 1} = {}) {
  const pts = loop ? [...points, points[0]] : points, g = new LineGeometry(); g.setPositions(pts.flat());
  const m = new LineMaterial({color: new THREE.Color(color).getHex(), linewidth: width, transparent: opacity < 1, opacity, worldUnits: false});
  m.resolution.set(innerWidth, innerHeight); const l = new Line2(g, m); l.computeLineDistances(); return l;
}
/** 矩形线框（在 xy 平面里，左下角为原点），双线时 inset 是第二根线往里缩的距离——玻璃、相框的厚度感 */
export function rectFrame(w, h, {color = '#5BA4D8', inset = 0, color2 = null, z = 0} = {}) {
  const grp = new THREE.Group();
  grp.add(polyline([[0, 0, z], [w, 0, z], [w, h, z], [0, h, z]], {color, loop: true}));
  if (inset) grp.add(polyline([[inset, inset, z], [w - inset, inset, z], [w - inset, h - inset, z], [inset, h - inset, z]], {color: color2 || color, loop: true}));
  return grp;
}

// ---------------------------------------------------------------- 剪影的枝（程序生成）
/** 画一根从 root 长出去的枝（2D，像素坐标），返回 {texture, canvas, tips:[{x,y,depth}]}：tips 是挂花的位置（沿小枝分布）。
 *  dir 主干方向（弧度，0 = 向右，π/2 = 向下），len 主干长，depth 分叉层数。颜色只用一个深色。 */
export function branchTexture({W, H, root = [-60, -40], dir = 0.55, len = 520, width = 26, depth = 7, color = '#03092A', seed = 3, spread = 0.55, droop = 0.18} = {}) {
  const R = rng(seed), c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  g.strokeStyle = color; g.lineCap = 'round'; const tips = [];
  function grow(x, y, a, l, w, d) {
    const segs = 5; let px = x, py = y, aa = a;
    for (let s = 0; s < segs; s++) {
      aa += R.range(-0.18, 0.18) + droop * 0.1; const nx = px + Math.cos(aa) * l / segs, ny = py + Math.sin(aa) * l / segs;
      g.lineWidth = Math.max(0.6, w * (1 - s / segs * 0.35)); g.beginPath(); g.moveTo(px, py); g.lineTo(nx, ny); g.stroke();
      if (d <= 2 || R() < 0.25) tips.push({x: nx, y: ny, depth: d});
      if (d > 0 && s >= 1 && R() < 0.55) grow(nx, ny, aa + (R() < 0.5 ? -1 : 1) * R.range(spread * 0.5, spread * 1.3), l * R.range(0.38, 0.62), w * 0.55, d - 1);
      px = nx; py = ny;
    }
    if (d > 0) { grow(px, py, aa + R.range(-spread, spread) * 0.6, l * R.range(0.55, 0.75), w * 0.62, d - 1); grow(px, py, aa + R.range(-spread, spread), l * R.range(0.4, 0.6), w * 0.5, d - 1); }
  }
  grow(root[0], root[1], dir, len, width, depth);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true;
  return {texture: t, canvas: c, tips};
}

// ---------------------------------------------------------------- 水面：底色 + 字 + 涟漪（涟漪会折射字）
const WATER_FS = /* glsl */`
  uniform vec3 uBg; uniform sampler2D uText; uniform vec2 uRes; uniform float uT;
  uniform vec4 uDrops[12];   // x,y 像素；z 落水时刻；w 强度（0 = 空）
  uniform float uSpeed, uGap, uRings, uLife, uWidth, uRefract, uAlpha;
  varying vec2 vUv;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  void main() {
    vec2 p = vec2(vUv.x * uRes.x, (1.0 - vUv.y) * uRes.y);        // 像素坐标，y 向下
    vec2 off = vec2(0.0); float ring = 0.0;
    for (int i = 0; i < 12; i++) {
      vec4 d = uDrops[i]; if (d.w <= 0.0) continue;
      float age = uT - d.z; if (age <= 0.0 || age > uLife) continue;
      vec2 v = p - d.xy; float r = length(v); vec2 n = v / max(r, 1e-3);
      float ang = atan(v.y, v.x);
      for (int k = 0; k < 4; k++) {
        if (float(k) >= uRings) break;
        float R = uSpeed * age - float(k) * uGap; if (R <= 0.0) continue;
        float wob = 3.0 * sin(ang * 5.0 + d.x) + 2.0 * sin(ang * 9.0 + d.y);   // 圈不是完美的圆
        float x = (r - R - wob) / uWidth;
        float fade = d.w * (1.0 - smoothstep(0.0, uLife, age)) * (1.0 - 0.25 * float(k));
        ring += exp(-x * x) * fade;
        off += n * (-x * exp(-x * x * 0.25)) * uRefract * fade;          // 圈经过的地方把字往外推、往里拉
      }
    }
    vec4 tx = texture2D(uText, (p + off) / uRes * vec2(1.0, 1.0) * vec2(1.0, -1.0) + vec2(0.0, 1.0));
    vec3 col = mix(uBg, tx.rgb, tx.a);
    col = mix(col, vec3(1.0), clamp(ring, 0.0, 1.0) * uAlpha);
    gl_FragColor = vec4(col, 1.0);
  }`;
/** 一整屏的水面（正交舞台用）：bg 底色、text 是 textTexture 的 canvas 放在屏幕上的位置（{tt, x, y} 左上角像素）。
 *  water.drop(x, y, t, strength) 登记一次落水；water.update(t) 每帧调用。 */
export class Water {
  constructor({W, H, bg = '#1C35D8', text = null, speed = 340, gap = 48, rings = 3, life = 2.2, width = 1.3, refract = 7, alpha = 0.75}) {
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
    if (text) g.drawImage(text.tt.canvas, Math.round(text.x), Math.round(text.y));
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.NoColorSpace; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false; tex.needsUpdate = true;
    this.drops = [];
    this.u = {uBg: {value: new THREE.Color(bg)}, uText: {value: tex}, uRes: {value: new THREE.Vector2(W, H)}, uT: {value: 0},
      uDrops: {value: Array.from({length: 12}, () => new THREE.Vector4(0, 0, 0, 0))}, uSpeed: {value: speed}, uGap: {value: gap}, uRings: {value: rings},
      uLife: {value: life}, uWidth: {value: width}, uRefract: {value: refract}, uAlpha: {value: alpha}};
    const m = new THREE.ShaderMaterial({uniforms: this.u, vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: WATER_FS, depthWrite: false, depthTest: false});
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(W, H), m); this.mesh.position.set(W / 2, -H / 2, -50); this.mesh.renderOrder = -10;
  }
  drop(x, y, t, s = 1) { this.drops.push([x, y, t, s]); return this; }
  update(t) { this.u.uT.value = t; this.drops.slice(0, 12).forEach((d, i) => this.u.uDrops.value[i].set(...d)); }
}

// ---------------------------------------------------------------- 事件表：画面和声音用同一份
/** 片子里登记的事件（门被冲开、落水、一阵风……），声音脚本读它。render.mjs --events 导出成 events.json。
 *  extra 里常用：main:true（题目的动词，音乐在它之后进）、x（-1 左 … 1 右，声像）、gain（dB）、dur（秒）、sound（指定用哪个声音）。 */
export const EVENTS = []; window.EVENTS = EVENTS;
export function event(t, type, extra = {}) { EVENTS.push({t: +t.toFixed(3), type, ...extra}); }
/** 连续量（比如"空中有多少朵花"）：fn(t) 返回一个数，导出时逐帧采样。声音脚本拿它控制风声、沙沙声的大小。 */
export const CURVES = {};
export function curve(name, fn) { CURVES[name] = fn; }
window.exportTimeline = (fps, dur) => {
  const curves = {};
  for (const k in CURVES) { curves[k] = []; for (let f = 0; f <= Math.round(dur * fps); f++) curves[k].push(+(+CURVES[k](f / fps)).toFixed(4)); }
  return {fps, duration: dur, events: [...EVENTS].sort((a, b) => a.t - b.t), curves};
};
