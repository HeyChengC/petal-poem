# -*- coding: utf-8 -*-
"""建一个空片子：只有一块画布、一个空场景和 seek(t)，没有任何画面。
    python new_film.py <目录> [--dur 11] [--fps 30] [--aspect 3:4] [--h 1440] [--font 名字=<ttf>,...] [--bg #A93A32] [--engine]
--font：拷字体进 fonts/ 并写好 @font-face，film.js 里用"名字"当 font-family。例：--font Cour=<等宽字体.ttf>,Song=<思源宋体.ttf>
--bg：页面底色，写成这条片的底色（不写就是黑，加载那一下会闪黑）。
--engine：把引擎库 petal.js（和它要的粗线条插件）一起拷进 lib/。
这是脚手架，不是模板：没有底色、没有物件、没有镜头、没有字。每条片的画面都从零写。"""
import json, shutil, sys
try: sys.stdout.reconfigure(encoding="utf-8")
except Exception: pass
from pathlib import Path

if len(sys.argv) < 2: sys.exit(__doc__)
opt = lambda k, d: type(d)(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
d = Path(sys.argv[1]); dur, fps, aspect, h, font = opt("--dur", 11.0), opt("--fps", 30), opt("--aspect", "3:4"), opt("--h", 1440), opt("--font", ""); bg = opt("--bg", "#000")
here = Path(__file__).resolve().parent
(d / "lib").mkdir(parents=True, exist_ok=True)
for f in ("three.module.js", "three.core.js"): shutil.copy2(here / "vendor" / f, d / "lib" / f)
if "--engine" in sys.argv:
    shutil.copy2(here / "petal.js", d / "lib" / "petal.js"); (d / "lib" / "lines").mkdir(exist_ok=True)
    for f in (here / "vendor" / "lines").glob("*.js"): shutil.copy2(f, d / "lib" / "lines" / f.name)
faces = ""
for item in filter(None, font.split(",")):
    name, _, f = item.partition("=") if "=" in item else (Path(item).stem, "", item)
    (d / "fonts").mkdir(exist_ok=True); shutil.copy2(f, d / "fonts" / Path(f).name)
    faces += "@font-face{font-family:'%s';src:url(fonts/%s)}" % (name, Path(f).name)
(d / "timeline.json").write_text(json.dumps(dict(duration=dur, fps=fps, aspect=aspect, height=h), indent=1), encoding="utf-8")
(d / "index.html").write_text("""<!doctype html>
<html><head><meta charset="utf-8">
<style>%shtml,body{margin:0;height:100%%;overflow:hidden;background:%s}canvas{display:block}</style></head>
<body><script type="module" src="./film.js"></script></body></html>
""" % (faces, bg), encoding="utf-8")
if not (d / "film.js").exists():
    (d / "film.js").write_text("""// 这一条片的全部画面。契约：seek(t) 只依赖 t——不用 Date、不用 requestAnimationFrame、不用 CSS 动画、不用没种子的 Math.random。
// 物理用固定步长从 0 秒算起（可以缓存中间状态，但同一个 t 必须画出同一帧）。
import * as THREE from './lib/three.module.js';
const W = innerWidth, H = innerHeight;
const renderer = new THREE.WebGLRenderer({antialias: true, preserveDrawingBuffer: true});
renderer.setPixelRatio(1); renderer.setSize(W, H); document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, W / H, 0.1, 200);

// 有种子的随机数：同一个种子永远给出同一串数
export function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

function draw(t) {
  // TODO：这一条片的画面
  renderer.render(scene, camera);
}
window.seek = t => draw(t);
window.ready = document.fonts.ready;
""", encoding="utf-8")
print(f"{d} 已建：index.html / film.js / timeline.json / lib/three（{dur}s @ {fps}fps, {aspect}, 高 {h}）")
print("下一步：node <skill>/scripts/render.mjs --dir", d, "--stills 0,1,2")
