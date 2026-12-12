// 逐帧渲染（petal-poem）：页面暴露 window.ready（Promise）和 window.seek(t)（画出第 t 秒那一帧，可以返回 Promise），
// Playwright 打开、逐帧截图，ffmpeg 编码；有 audio.wav 就一起封进去。
//   node render.mjs --dir <片子目录> --stills 0.5,1.2,6            # 静帧 → out/still_*.png
//   node render.mjs --dir <片子目录> --video                       # 整片 → out/film.mp4（默认 1080×1440，有声）
//   node render.mjs --dir <片子目录> --video --h 720 --range 0:4   # 预览一段
//   node render.mjs --dir <片子目录> --strip 1.0:1.6:0.05          # 连续帧条 → out/strip_*.jpg（看动作）
//   node render.mjs --dir <片子目录> --events                      # 事件表 + 连续量 → events.json（sound.py 读它）
// 片子目录里要有 index.html + timeline.json（{"duration":11,"fps":30,"aspect":"3:4"}），用到的东西都放在目录里。
import fs from 'node:fs/promises'; import fsSync from 'node:fs'; import path from 'node:path'; import http from 'node:http';
import {spawn, spawnSync} from 'node:child_process'; import {once} from 'node:events';
import {createRequire} from 'node:module'; import {fileURLToPath} from 'node:url';

const arg = k => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : null; };
const has = k => process.argv.includes(k);

// ── 加速（2026-12-12）：浏览器优先用显卡画、视频优先用显卡压；哪一步用不了就自动退回 CPU，画面一样，只是慢 ──
// 环境变量：RENDER_GPU=0 浏览器不用显卡；RENDER_GPU=high 双显卡笔记本强制用独显（WebGL/3D 重的片子可能更快；普通页面集显截图反而快）
//           RENDER_ENC=libx264（或 h264_nvenc / h264_amf / h264_qsv / h264_videotoolbox）指定编码器，不自动试
const GPU_ARGS = process.env.RENDER_GPU === '0' ? [] : ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-gpu-rasterization', '--enable-unsafe-swiftshader',
  ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : process.platform === 'darwin' ? ['--use-angle=metal'] : []),
  ...(process.env.RENDER_GPU === 'high' ? ['--force_high_performance_gpu'] : [])];
// 同一个画质档（crf）在各编码器上的参数。实测（1080×1920，SSIM/PSNR）：nvenc -cq N 画质 ≥ libx264 -crf N；amf 要 qp = N-2 才追平
function encArgs(enc, crf, preset = 'medium') {
  const q = Number(crf);
  if (enc === 'h264_nvenc') return ['-c:v', enc, '-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', String(q), '-b:v', '0', '-maxrate', '200M', '-bufsize', '400M', '-bf', '3', '-profile:v', 'high'];
  if (enc === 'h264_amf') return ['-c:v', enc, '-quality', 'quality', '-rc', 'cqp', '-qp_i', String(q - 2), '-qp_p', String(q - 2), '-qp_b', String(q - 2)];
  if (enc === 'h264_qsv') return ['-c:v', enc, '-preset', 'veryslow', '-global_quality', String(q - 2)];
  if (enc === 'h264_videotoolbox') return ['-c:v', enc, '-q:v', String(Math.round(100 - 2 * q)), '-allow_sw', '0'];
  return ['-c:v', 'libx264', '-preset', preset, '-crf', String(q)];
}
// 按 N卡 → A卡 → Intel核显 → Mac → CPU 的顺序，真的拿每个编码器压 8 帧试，压得出来才用（只看 ffmpeg -encoders 不可靠：没 N 卡的电脑也会列出 nvenc）。
// 主进程试一次写进环境变量，各路子进程继承：每段编码器一样，才能无损拼接
function pickEncoder(ff) {
  if (process.env.RENDER_ENC) return process.env.RENDER_ENC;
  const order = ['h264_nvenc', 'h264_amf', 'h264_qsv', ...(process.platform === 'darwin' ? ['h264_videotoolbox'] : [])];
  const ok = e => spawnSync(ff, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=640x360:r=30', '-frames:v', '8', ...encArgs(e, 18), '-pix_fmt', 'yuv420p', '-f', 'null', '-'], {stdio: 'ignore', timeout: 20000}).status === 0;
  return (process.env.RENDER_ENC = order.find(ok) ?? 'libx264');
}
// 截帧直接走 CDP（同样的 JPEG 质量，少一层包装，实测快 10–25%）；拿不到 CDP 就退回 page.screenshot
async function grabber(p) {
  try {
    const s = await p.context().newCDPSession(p);
    // CDP 截图不认 Playwright 的 deviceScaleFactor（实测 1.5 倍只截出 1280×720），在这条截图通道上再设一次
    const d = await p.evaluate(() => devicePixelRatio), v = p.viewportSize();
    if (d !== 1 && v) await s.send('Emulation.setDeviceMetricsOverride', {width: v.width, height: v.height, deviceScaleFactor: d, mobile: false});
    return async ({type = 'jpeg', quality = 90} = {}) => Buffer.from((await s.send('Page.captureScreenshot', type === 'png' ? {format: 'png', optimizeForSpeed: true} : {format: 'jpeg', quality})).data, 'base64');
  } catch { return o => p.screenshot(o); }
}
const here = path.dirname(fileURLToPath(import.meta.url));
let local = {}; try { local = JSON.parse(fsSync.readFileSync(path.join(here, 'local.json'), 'utf8')); } catch {}
function loadPlaywright() {
  for (const t of [process.env.PLAYWRIGHT_FROM, local.playwright_from, path.join(process.cwd(), 'package.json'), fileURLToPath(import.meta.url)].filter(Boolean))
    for (const name of ['playwright', 'playwright-core']) { try { return createRequire(t)(name); } catch {} }
  throw new Error('找不到 playwright：在 scripts/local.json 写 "playwright_from": "<装了 playwright 的目录>/package.json"');
}
const FFMPEG = local.ffmpeg && fsSync.existsSync(local.ffmpeg) ? local.ffmpeg : 'ffmpeg';
const {chromium} = loadPlaywright();
const dir = path.resolve(arg('--dir') ?? '.');
const T = JSON.parse(await fs.readFile(path.join(dir, 'timeline.json'), 'utf8'));
const [aw, ah] = String(T.aspect ?? '3:4').split(':').map(Number);
const H = Number(arg('--h') ?? (T.height ?? 1440)), W = Math.round(H * aw / ah / 2) * 2;
const fps = T.fps ?? 30, out = path.join(dir, 'out'); await fs.mkdir(out, {recursive: true});
const mime = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff2': 'font/woff2'};

const worker = arg('--worker'); let port = Number(arg('--port')), server;
if (!worker) {
  server = http.createServer(async (q, r) => {
    try { const p = path.join(dir, decodeURIComponent(new URL(q.url, 'http://x').pathname)); if (!p.startsWith(dir)) throw 0;
      const body = await fs.readFile(p); r.writeHead(200, {'Content-Type': mime[path.extname(p).toLowerCase()] ?? 'application/octet-stream'}).end(body); }
    catch { r.writeHead(404).end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); port = server.address().port;
}
// WebGL：优先用显卡（见文件头 GPU_ARGS），不行时 Chromium 自己退到 SwiftShader（慢，但画面一样）
const GL_ARGS = ['--force-color-profile=srgb', '--disable-lcd-text', ...GPU_ARGS];
async function openPage() {
  const b = await chromium.launch({args: GL_ARGS}); const p = await b.newPage({viewport: {width: W, height: H}, deviceScaleFactor: 1}); const errs = [];
  p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  p.on('response', s => { if (s.status() >= 400) errs.push(s.status() + ' ' + s.url()); });
  await p.goto(`http://127.0.0.1:${port}/index.html`);
  await p.waitForFunction(() => window.ready && typeof window.seek === 'function', null, {timeout: 30000}).catch(() => {});
  if (!(await p.evaluate(() => typeof window.seek === 'function'))) { console.error('页面没有 window.seek（脚本报错或没加载）：', errs.slice(0, 8)); process.exit(3); }
  await p.evaluate(() => window.ready);
  return {b, p, errs};
}
const shot = async (p, t, o) => { await p.evaluate(t => window.seek(t), t); return p.screenshot({...o, animations: 'disabled'}); };
const report = errs => { if (errs.length) console.log('页面报错（先修再看帧）：', [...new Set(errs)].slice(0, 8)); };

if (has('--events')) {                                       // 事件表 + 连续量 → events.json（给 sound.py）
  const {b, p, errs} = await openPage();
  const tl = await p.evaluate(([fps, dur]) => window.exportTimeline ? window.exportTimeline(fps, dur) : {fps, duration: dur, events: window.EVENTS ?? [], curves: {}}, [fps, T.duration]);
  await b.close(); server.close(); report(errs);
  await fs.writeFile(path.join(dir, 'events.json'), JSON.stringify(tl));
  console.log(`events.json：${tl.events.length} 个事件，连续量 ${Object.keys(tl.curves).join('、') || '无'}`); process.exit(0);
}
if (arg('--stills')) {
  const {b, p, errs} = await openPage(); const ts = arg('--stills').split(',').map(Number);
  for (const t of ts) await shot(p, t, {path: path.join(out, `still_${t.toFixed(2)}.png`)});
  await b.close(); server.close(); report(errs); console.log(`静帧 ${ts.length} 张 → ${out}`); process.exit(0);
}
if (arg('--strip')) {                                         // 连续帧条：一个动作前后按固定步长排开
  const [a, z, st] = arg('--strip').split(':').map(Number); const {b, p, errs} = await openPage(); const ims = [];
  for (let t = a; t <= z + 1e-6; t += st) { const f = path.join(out, `_strip_${ims.length}.png`); await shot(p, t, {path: f}); ims.push([t, f]); }
  await b.close(); server.close(); report(errs);
  const cols = Math.min(8, ims.length), tw = 270, name = path.join(out, `strip_${a}-${z}.jpg`);
  const inputs = ims.flatMap(([, f]) => ['-i', f]);
  const lay = ims.map((_, i) => `${(i % cols) * tw}_${Math.floor(i / cols) * Math.round(tw * H / W)}`).join('|');
  const lab = ims.map(([t], i) => `[${i}:v]scale=${tw}:-2,drawtext=fontfile='C\:/Windows/Fonts/consola.ttf':text='${t.toFixed(2)}':x=6:y=6:fontsize=18:fontcolor=yellow:box=1:boxcolor=black[v${i}]`).join(';');
  spawnSync(FFMPEG, ['-v', 'error', '-y', ...inputs, '-filter_complex', `${lab};${ims.map((_, i) => `[v${i}]`).join('')}xstack=inputs=${ims.length}:layout=${lay}:fill=black`, '-frames:v', '1', name], {stdio: 'inherit'});
  for (const [, f] of ims) await fs.rm(f); console.log(name); process.exit(0);
}
const [ra, rb] = (arg('--range') ?? `0:${T.duration}`).split(':').map(Number);
const F0 = Math.round(ra * fps), F1 = Math.min(Math.ceil(T.duration * fps), Math.round(rb * fps));
if (worker) {
  const [a, z] = worker.split(':').map(Number); const {b, p, errs} = await openPage();
  const enc = spawn(FFMPEG, ['-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(fps), '-i', 'pipe:0', ...encArgs(pickEncoder(FFMPEG), H >= 1080 ? 15 : 19),
    '-pix_fmt', 'yuv420p', '-r', String(fps), path.join(out, `_seg_${H}_${a}.mp4`)], {stdio: ['pipe', 'ignore', 'inherit']});
  for (let f = a; f < z; f++) { const buf = await shot(p, f / fps, {type: 'jpeg', quality: H >= 1080 ? 96 : 92}); if (!enc.stdin.write(buf)) await once(enc.stdin, 'drain'); }
  enc.stdin.end(); await once(enc, 'exit'); await b.close(); if (errs.length) { console.error([...new Set(errs)].slice(0, 5)); process.exit(2); } process.exit(0);
}
if (has('--video')) {
  console.log(`编码器 ${pickEncoder(FFMPEG)}｜浏览器显卡 ${GPU_ARGS.length ? '开' : '关（RENDER_GPU=0）'}`);
  const n = Math.max(1, Math.min(Number(arg('--workers') ?? 4), F1 - F0)); const per = Math.ceil((F1 - F0) / n); const segs = []; const t0 = Date.now();
  await Promise.all(Array.from({length: n}, (_, i) => { const a = F0 + i * per, z = Math.min(F1, a + per); if (a >= z) return;
    segs.push(path.join(out, `_seg_${H}_${a}.mp4`));
    const c = spawn(process.execPath, [fileURLToPath(import.meta.url), '--dir', dir, '--h', String(H), '--worker', `${a}:${z}`, '--port', String(port)], {stdio: 'inherit'});
    return once(c, 'exit').then(([code]) => { if (code) { console.error('worker 失败', a, z, code); process.exit(1); } }); }));
  segs.sort((x, y) => Number(x.match(/_(\d+)\.mp4$/)[1]) - Number(y.match(/_(\d+)\.mp4$/)[1]));
  const lst = path.join(out, '_segs.txt'); await fs.writeFile(lst, segs.map(s => `file '${s.replace(/\\/g, '/')}'`).join('\n'));
  const suffix = (ra > 0 || rb < T.duration) ? `_${ra}-${rb}` : ''; const vis = path.join(out, `visual_${H}${suffix}.mp4`);
  spawnSync(FFMPEG, ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', lst, '-c', 'copy', vis], {stdio: 'inherit'});
  for (const s of [...segs, lst]) await fs.rm(s, {force: true});
  const wav = path.join(dir, 'audio.wav'); let final = vis;
  if (fsSync.existsSync(wav) && !suffix) {
    final = path.join(out, H >= 1080 ? 'film.mp4' : `film_${H}.mp4`);
    spawnSync(FFMPEG, ['-v', 'error', '-y', '-i', vis, '-i', wav, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-shortest', final], {stdio: 'inherit'});
  }
  server.close(); console.log(`${final}  （${F1 - F0} 帧，${((Date.now() - t0) / 1000).toFixed(1)}s）`); process.exit(0);
}
console.log('用法见文件头'); process.exit(1);
