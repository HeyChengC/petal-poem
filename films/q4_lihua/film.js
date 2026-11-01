// 千树万树梨花开 —— 一排梨树斜着退向天边。春风从背后来：最近的那棵先"啵"地开满，接着一棵接一棵往远处开，越来越快，开到看不见的地方。
// 导演表见 director.md。
import * as THREE from './lib/three.module.js';
import {stage, Sim, Flowers, rng, hex, quat, spring, smooth, clamp, lerp, noise3, textTexture, floorText, event, curve} from './lib/petal.js';
import {LineSegments2} from './lib/lines/LineSegments2.js';
import {LineSegmentsGeometry} from './lib/lines/LineSegmentsGeometry.js';
import {LineMaterial} from './lib/lines/LineMaterial.js';

// ---------------------------------------------------------------- 颜色：一个底色；枝比底深；字比底浅；花是唯一的白
// 朱红底（宫墙那种红）上开白花：白最跳；枝是墨一样的深红褐；字是很浅的粉
const PAL = {bg: '#A93A32', branch: '#3E110D', text: '#F3D5CA', petal: '#FFFFFF', bud: '#F6DED8', center: '#F2EBC8', anther: '#7A1F35'};
const EYE = 2.4, PITCH = 0.157;
const S = stage({bg: PAL.bg, fov: 50, pos: [0, EYE, 0], lookAt: [0, EYE - 30 * Math.tan(PITCH), -30]});
const {scene, camera} = S; const CAM = camera.position.clone();
const BG = hex(PAL.bg), BR = hex(PAL.branch);

// ---------------------------------------------------------------- 一排树：从右前方斜着退向左边的天边
const BETA = 0.21;                                            // 这排树和视线的夹角：越小越往画面深处收
const U = [-Math.sin(BETA), 0, -Math.cos(BETA)];              // 沿着这排树往远处
const N = [-Math.cos(BETA), 0, Math.sin(BETA)];               // 垂直于这排树、朝镜头这一侧
const A = [2.6, -7.4];                                       // 最近那棵的树根（x, z）
const rowPoint = (s, off = 0) => [A[0] + U[0] * s - N[0] * off, A[1] + U[2] * s - N[2] * off];   // 沿排走 s 米，往后排退 off 米

// ---------------------------------------------------------------- 时间表（画面和声音都从这里取）
const T_BUDS = 0.45, T_MAIN = 1.0;
/** 第一阵风沿着这排树往远处走：最近的几棵一棵一棵地开（看得清），越往远越快，约 3 秒开到天边 */
const front1 = (s, row) => T_MAIN + row * 0.1 + 1.95 * (1 - Math.exp(-s / 70)) + s * 0.0004;
const front2 = (s, row) => 3.9 + row * 0.06 + 1.3 * (1 - Math.exp(-s / 90));          // 第二阵风：剩下的花苞再开一轮
const GUST = {t0: 6.6, near: 7.0, t1: 8.0};                                           // 转：回风从天边沿着这排树吹回来
const gustReach = s => GUST.near - (GUST.near - GUST.t0) * clamp(s / 300);

// ---------------------------------------------------------------- 树
const norm = v => { const l = Math.hypot(...v) || 1; return v.map(c => c / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function diverge(d, ang, roll) {
  const u = norm(cross(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), v = cross(d, u);
  const ax = u.map((c, i) => c * Math.cos(roll) + v[i] * Math.sin(roll)), c = cross(ax, d);
  return norm(d.map((x, i) => x * Math.cos(ang) + c[i] * Math.sin(ang)));
}
/** 一棵梨树：中央主干往上，侧枝分层长出来（下层平而长，上层斜而短），冠是直立的椭圆。
 *  segs：[层, 起点, 终点]（相对树根）；spots：开花的位置，沿二级以下的枝每隔 step 一个 */
function growTree(r, h, levels, step) {
  const segs = [], spots = [], trunkH = h * r.range(0.22, 0.28);
  function branch(p, d, len, lev, droop = 0) {
    const n = 3, pts = [p]; let dd = d;
    for (let i = 0; i < n; i++) { dd = norm([dd[0] + r.gauss() * 0.12, dd[1] + 0.05 - droop, dd[2] + r.gauss() * 0.12]); pts.push(pts[i].map((c, j) => c + dd[j] * len / n)); }
    for (let i = 0; i < n; i++) segs.push([lev, pts[i], pts[i + 1]]);
    if (lev >= 2) for (let i = 0; i < n; i++) { const a = pts[i], b = pts[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      for (let s = r() * step; s < L; s += step * r.range(0.7, 1.3)) spots.push(a.map((c, j) => c + (b[j] - c) * s / L)); }
    if (lev >= levels) { spots.push(pts[n]); return; }
    const kids = lev < 2 ? 3 : 2 + (r() < 0.4 ? 1 : 0);
    for (let k = 0; k < kids; k++) {
      const at = k === 0 ? n : 1 + Math.floor(r() * (n - 1)), nd = norm(diverge(dd, r.range(0.35, 0.7), r() * Math.PI * 2).map((c, i) => c + (i === 1 ? 0.18 : 0)));
      branch(pts[at], nd, len * r.range(0.55, 0.7), lev + 1, droop * 0.5);
    }
  }
  const lead = [[0, 0, 0]]; for (let i = 1; i <= 6; i++) lead.push([r.gauss() * 0.03 * h * i / 6, h * 0.92 * i / 6, r.gauss() * 0.03 * h * i / 6]);
  for (let i = 0; i < 6; i++) segs.push([lead[i][1] < trunkH ? 0 : 1, lead[i], lead[i + 1]]);
  const tiers = 7, az0 = r() * Math.PI * 2;
  for (let k = 0; k < tiers; k++) {
    const f = k / (tiers - 1), y = lerp(trunkH, h * 0.86, f), at = lead[Math.min(6, Math.round(y / (h * 0.92) * 6))].map((c, i) => i === 1 ? y : c);
    const nb = k < 3 ? 3 : 2;
    for (let m = 0; m < nb; m++) {
      const az = az0 + k * 2.4 + m / nb * Math.PI * 2 + r.range(-0.3, 0.3), tl = lerp(1.15, 0.5, f) + r.range(-0.12, 0.12);
      branch(at, [Math.sin(tl) * Math.cos(az), Math.cos(tl), Math.sin(tl) * Math.sin(az)], h * lerp(0.36, 0.14, f) * r.range(0.85, 1.15), Math.min(levels, 2), lerp(0.06, 0, f));
    }
  }
  return {segs, spots};
}
const TREES = [], R = rng(1031);
const ROWS = 3, SPACING = 4.4;
for (let row = 0; row < ROWS; row++)
  for (let k = 0, s = row * SPACING * 0.5; s < 330; k++, s += SPACING * R.range(0.92, 1.08)) {
    const [x, z] = rowPoint(s, row * 6.5);
    const d = Math.hypot(x, EYE - 2, z); if (Math.abs(x) > -z * 0.4 + 6) continue;   // 画面外的不要
    TREES.push({x: x + R.gauss() * 0.1, z: z + R.gauss() * 0.1, s, row, h: R.range(4.3, 4.9), d});
  }
for (const tr of TREES) {
  const r = rng(Math.round((tr.x + 300) * 1000 + (tr.z + 600) * 7));
  Object.assign(tr, growTree(r, tr.h, tr.d < 25 ? 4 : tr.d < 80 ? 4 : 3, tr.d < 25 ? 0.13 : tr.d < 80 ? 0.22 : 0.4));
  tr.fade = clamp(tr.row * 0.3 + 0.95 * smooth(6, 90, tr.d));                 // 越远、越靠后排，越往底色里退
  tr.w1 = front1(tr.s, tr.row) + (tr.s < 1 ? 0 : r.range(0, 0.06));
  tr.w2 = front2(tr.s, tr.row) + r.range(0, 0.08);
  tr.sway = r.range(0.8, 1.2); tr.near = tr.d < 30;
}

// ---------------------------------------------------------------- 枝：按层分粗细（世界单位，近粗远细，像剪影）
const WIDTH = [0.055, 0.03, 0.017, 0.0095, 0.006, 0.004];
function lineBatch(segs, width, colors) {
  const g = new LineSegmentsGeometry(); g.setPositions(segs.flat()); g.setColors(colors.flat());
  const m = new LineMaterial({linewidth: width, worldUnits: true, vertexColors: true}); m.resolution.set(innerWidth, innerHeight);
  return new LineSegments2(g, m);
}
const swayers = [];
{ const still = {};
  for (const tr of TREES) {
    const col = BR.map((c, i) => lerp(c, BG[i], tr.fade));
    if (tr.near) {                                              // 近处的树单独成组，跟着风晃
      const g = new THREE.Group(), byL = {}; g.position.set(tr.x, 0, tr.z);
      for (const [l, a, b] of tr.segs) (byL[l] ??= []).push([...a, ...b]);
      for (const l in byL) g.add(lineBatch(byL[l], WIDTH[l], byL[l].map(() => [...col, ...col])));
      scene.add(g); tr.group = g; swayers.push(tr);
    } else for (const [l, a, b] of tr.segs) (still[l] ??= []).push([[a[0] + tr.x, a[1], a[2] + tr.z, b[0] + tr.x, b[1], b[2] + tr.z], col]);
  }
  for (const l in still) scene.add(lineBatch(still[l].map(s => s[0]), WIDTH[l], still[l].map(s => [...s[1], ...s[1]])));
}

// ---------------------------------------------------------------- 风让树晃：被风扫过时往远处一甩（欠阻尼），回风时往镜头这边压
const gustAt = (s, t) => { const ta = gustReach(s); return smooth(ta, ta + 0.35, t) * (1 - smooth(GUST.t1 - 0.25, GUST.t1 + 0.5, t)); };
const kick = (t, t0, a, f = 0.85) => t > t0 ? a * Math.exp(-(t - t0) * 1.5) * Math.sin((t - t0) * 2 * Math.PI * f) : 0;
function lean(tr, t) {                                          // 绕"垂直于排"的轴转：正的往远处（+U）倒
  return tr.sway * (0.01 * smooth(T_BUDS, T_MAIN, t) * (1 - smooth(T_MAIN, T_MAIN + 0.6, t)) + kick(t, tr.w1, 0.02) + kick(t, tr.w2, 0.012)
    - 0.045 * gustAt(tr.s, t) - kick(t, GUST.t1, 0.016) + 0.004 * noise3(tr.x * 0.3, t * 0.6, 3.1));
}
const AXIS = new THREE.Vector3(N[0], 0, N[2]).negate();         // 绕这个轴转正角，树梢往 +U 去
function leanPos(tr, p, a) {
  const al = p[0] * U[0] + p[2] * U[2], ac = p[0] * N[0] + p[2] * N[2], c = Math.cos(a), s = Math.sin(a);
  const al2 = al * c + p[1] * s, y2 = -al * s + p[1] * c; return [tr.x + U[0] * al2 + N[0] * ac, y2, tr.z + U[2] * al2 + N[2] * ac];
}

// ---------------------------------------------------------------- 花
function blossomTexture(size = 256) {                          // 红 = 五片圆花瓣，绿 = 花心，蓝 = 花药（深玫瑰色小点）
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d'), m = size / 2, r = rng(5);
  g.fillStyle = '#ff0000';
  for (let i = 0; i < 5; i++) { const a = i / 5 * Math.PI * 2 - Math.PI / 2; g.beginPath(); g.ellipse(m + Math.cos(a) * size * 0.2, m + Math.sin(a) * size * 0.2, size * 0.235, size * 0.205, a, 0, Math.PI * 2); g.fill(); }
  g.fillStyle = '#00ff00'; g.beginPath(); g.arc(m, m, size * 0.1, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#0000ff';
  for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2 + r() * 0.25, rr = size * r.range(0.07, 0.115); g.beginPath(); g.arc(m + Math.cos(a) * rr, m + Math.sin(a) * rr, size * 0.02, 0, Math.PI * 2); g.fill(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.anisotropy = 4; t.needsUpdate = true; return t;
}
const B = [];
for (const tr of TREES) {
  const r = rng(Math.round((tr.x + 300) * 977 + (tr.z + 600) * 13));
  const per = tr.d < 25 ? 3 : 1, size = 0.085 + Math.max(0, tr.d - 25) * 0.0007;
  for (const sp of tr.spots) for (let k = 0; k < per; k++) {
    const wave = r() < 0.58 ? 1 : 2;
    const al = sp[0] * U[0] + sp[2] * U[2];                        // 风从镜头这边来：树里离镜头近的一侧先开
    const inTree = tr.s < 1 ? clamp((al + tr.h * 0.4) / (tr.h * 0.8)) * 0.09 + Math.pow(r(), 1.5) * 0.07   // 最近那棵：0.15 秒内一下子开满
      : clamp((al + tr.h * 0.4) / (tr.h * 0.8)) * 0.16 + Math.pow(r(), 1.5) * 0.1;
    B.push({tr, p: [sp[0] + r.gauss() * 0.05, sp[1] + r.gauss() * 0.05, sp[2] + r.gauss() * 0.05], size: size * r.range(0.8, 1.15), wave,
      tb: (wave === 1 ? tr.w1 : tr.w2) + inTree, q: quat.mul(quat.axis(r.gauss(), r.gauss(), 0.3, r.range(0, 1.1)), quat.axis(0, 0, 1, r() * 6.28)),
      seed: r() * 1000, loose: tr.d < 22 && r() < (tr.s < 1 ? 0.17 : 0.08) && sp[1] > tr.h * 0.3});
  }
}
const ORDER = B.map((b, i) => [b.tr.d - (b.p[0] * U[0] + b.p[2] * U[2]) * 0.02, i]).sort((u, v) => v[0] - u[0]).map(u => u[1]);   // 远的先画
const POP = {freq: 3.0, zeta: 0.4};
function openness(b, t) {                                       // 0 = 还没有，≤0.28 = 花苞，1 = 开了（过冲一点再回）
  const bud0 = b.tr.s < 1 && b.wave === 1 ? T_BUDS : b.tb - 0.45;
  if (t < bud0) return 0;
  if (t < b.tb) return 0.32 * smooth(bud0, Math.max(bud0 + 0.05, b.tb - 0.05), t);
  const grow = b.wave === 1 ? 0.85 + 0.15 * smooth(3.9, 5.1, t) : 1;   // 第二阵风来时，第一轮的花也再张开一点
  return spring(t, {t0: b.tb, from: 0.32, to: 1, ...POP}) * grow;
}

// ---------------------------------------------------------------- 转：回风把近处几棵树上的一部分花吹下来，沿着这排树卷向镜头，落在地上
const LOOSE = B.map((b, i) => b.loose ? i : -1).filter(i => i >= 0), LOOSE_J = new Map(LOOSE.map((i, j) => [i, j]));
for (const i of LOOSE) { const b = B[i]; b.td = gustReach(b.tr.s) + 0.05 + Math.pow(rng(b.seed)(), 1.3) * 0.6; }
function gustWind(x, y, z, t, seed) {                          // 回风沿 -U（往镜头）吹，带一点往 +N（画面左下那片空地）
  const s = Math.max(0, (x - A[0]) * U[0] + (z - A[1]) * U[2]), g = gustAt(s, t), back = g * 3.6 + 0.25, side = g * 5.2 + noise3(x * 0.5, t * 0.9, seed) * 1.0;
  return [-U[0] * back + N[0] * side, g * 2.0 * Math.exp(-y / 4) + noise3(seed, y * 0.6, t * 1.1) * 0.6, -U[2] * back + N[2] * side + noise3(t * 0.8, seed, z * 0.4) * 0.3];
}
const sim = new Sim({dt: 1 / 120, every: 0.25, init: () => ({p: new Float32Array(LOOSE.length * 3), v: new Float32Array(LOOSE.length * 3), st: new Int8Array(LOOSE.length), landT: new Float32Array(LOOSE.length)}),
  step(s, t, dt) {
    for (let j = 0; j < LOOSE.length; j++) {
      const b = B[LOOSE[j]], k = j * 3;
      if (s.st[j] === 0) { if (t < b.td) continue; s.st[j] = 1; s.p.set(leanPos(b.tr, b.p, lean(b.tr, t)), k); const r = rng(b.seed + 1), vb = r.range(1.5, 4.5), vs = r.gauss() * 0.8;
        s.v.set([-U[0] * vb + N[0] * vs, r.range(-0.2, 1.3), -U[2] * vb + N[2] * vs], k); }
      if (s.st[j] === 2) continue;
      const w = gustWind(s.p[k], s.p[k + 1], s.p[k + 2], t, b.seed);
      for (let a = 0; a < 3; a++) s.v[k + a] += (w[a] - s.v[k + a]) * 1.8 * dt;
      s.v[k + 1] -= 3.3 * dt;
      for (let a = 0; a < 3; a++) s.p[k + a] += s.v[k + a] * dt;
      if (s.p[k + 1] <= 0.004) { s.p[k + 1] = 0.004; s.st[j] = 2; s.landT[j] = t; }
    }
  }});

// ---------------------------------------------------------------- 画
const tex = blossomTexture(), FL = new Flowers({count: B.length + 10, map: tex, halo: PAL.anther, glow: 1}); scene.add(FL.mesh);
const WHITE = hex(PAL.petal), BUD = hex(PAL.bud), CEN = hex(PAL.center), toCam = new THREE.Vector3(), tq = new THREE.Quaternion(), zA = new THREE.Vector3(0, 0, 1);
const facing = p => { toCam.set(CAM.x - p[0], CAM.y - p[1], CAM.z - p[2]).normalize(); tq.setFromUnitVectors(zA, toCam); return [tq.x, tq.y, tq.z, tq.w]; };
const FOCUS = 8;
const blossomColor = (b, k) => BUD.map((u, i) => lerp(lerp(u, WHITE[i], smooth(0.3, 0.75, k)), BG[i], b.tr.fade * 0.6));
let airCount = 0;
function draw(t) {
  for (const tr of swayers) tr.group.quaternion.setFromAxisAngle(AXIS, lean(tr, t));
  const s = t >= GUST.t0 ? sim.at(t) : null, flying = []; airCount = 0;
  if (s) for (let j = 0; j < LOOSE.length; j++) if (s.st[j]) {
    const b = B[LOOSE[j]], k = j * 3, p = [s.p[k], s.p[k + 1], s.p[k + 2]], d = Math.hypot(p[0] - CAM.x, p[1] - CAM.y, p[2] - CAM.z);
    if (d < 0.5 || p[2] > -0.3) continue;
    let q; if (s.st[j] === 1) { airCount++; const age = t - b.td; q = quat.mul(facing(p), quat.mul(quat.axis(1, 0.4, 0, age * 4.5 + b.seed), quat.axis(0, 0, 1, age * 2))); }
    else q = quat.slerp(quat.mul(facing(p), quat.axis(1, 0, 0, b.seed)), quat.flat(b.seed), clamp((t - s.landT[j]) / 0.12));
    flying.push([d, b, p, q]);
  }
  flying.sort((u, v) => v[0] - u[0]);
  FL.begin(); let fi = 0;
  const addFlying = dmin => { while (fi < flying.length && flying[fi][0] >= dmin) { const [d, b, p, q] = flying[fi++]; FL.add(p, q, b.size, WHITE, CEN, 1, clamp((FOCUS - d - 3) / 4)); } };
  for (const i of ORDER) {
    const b = B[i]; if (s && b.loose && s.st[LOOSE_J.get(i)]) continue;
    const k = openness(b, t); if (k <= 0.001) continue;
    addFlying(b.tr.d);
    const p = b.tr.near ? leanPos(b.tr, b.p, lean(b.tr, t)) : [b.tr.x + b.p[0], b.p[1], b.tr.z + b.p[2]];
    FL.add(p, quat.mul(facing(p), b.q), b.size * k, blossomColor(b, k), CEN, 1, 0);
  }
  addFlying(-1); FL.commit(); S.render();
}

// ---------------------------------------------------------------- 地上的字：躺在这排树前面的空地上，左端远、右端近
const ZH = 'Song';                                               // 地上那行诗的字体（样张比过：Kai 楷体 / Song 宋体 / Fang 仿宋）
async function makeText() {
  await Promise.all([document.fonts.load(`64px ${ZH}`, '千树万树梨花开'), document.fonts.load('64px Cour')]).catch(() => {});   // 没有字体文件就退到系统字体，片子照样能跑
  const A0 = [-1.6, -5.9], ang = 0.36, rd = [Math.cos(ang), Math.sin(ang)], dn = [-Math.sin(ang), Math.cos(ang)];   // 读的方向、往下一行的方向
  const poem = textTexture(['千树万树梨花开'], {font: ZH, emPx: 160, color: PAL.text, bold: 0.02});
  scene.add(floorText(poem, {at: A0, emWorld: 0.4, angle: ang}));
  const sig = textTexture(['Designed by ChengC.'], {font: 'Cour', emPx: 128, color: PAL.text, bold: 0.035});   // 署名缩小，跟在诗后面一行
  scene.add(floorText(sig, {at: [A0[0] + dn[0] * 0.5 + rd[0] * 0.9, A0[1] + dn[1] * 0.5 + rd[1] * 0.9], emWorld: 0.11, angle: ang}));
}

// ---------------------------------------------------------------- 事件 + 连续量（声音读它们）
event(0.3, 'approach', {dur: T_MAIN - 0.3, x: 0.5});
event(T_MAIN, 'bloom', {main: true, x: 0.6});
event(3.55, 'approach', {dur: 0.4, gain: -6, x: 0.3});
event(GUST.t0, 'gust', {dur: GUST.t1 - GUST.t0 + 0.5, x: 0.2});
const rate = (t, dt = 1 / 30) => { let n = 0; for (const b of B) if (b.tb > t - dt && b.tb <= t) n += 25 / Math.max(25, b.tr.d); return n / dt; };
curve('bloom', t => rate(t));
curve('air', t => { draw(t); return airCount; });

window.seek = t => draw(t);
window.ready = (async () => { await makeText(); draw(0); })();
