# -*- coding: utf-8 -*-
"""petal-poem 的量具：给一条成片出一页数字，和两条参考片的区间比。考卷打分、背临对照、样片前自查都用它。
    python petal_metrics.py report <成片.mp4> [--text "屏上那一行字"] [--out <目录>]   全部指标 + 区间比较 → <目录>/metrics.md
    python petal_metrics.py curve  <成片.mp4>     画面占用曲线（花占画面多少，随时间）
    python petal_metrics.py still  <成片.mp4>     镜头动没动（盯第一帧里就有的字和线稿）
    python petal_metrics.py blobs  <成片.mp4>     花的数量、大小、速度
    python petal_metrics.py text   <成片.mp4> "<字>"   第一秒读不读得到；字有没有被世界碰到（盖住、扰动）
    python petal_metrics.py audio  <成片.mp4>     响度、峰值、结尾淡出、起音
    python petal_metrics.py sheet  <成片.mp4> [--step 0.5]   概览拼图（用 Read 看）
依赖：ffmpeg（local.json 或 PATH）、numpy、opencv、pillow；text 要 rapidocr-onnxruntime。
数字都换算成占画面宽的百分比（%W），换分辨率也能比。"""
import json, math, os, re, subprocess, sys, tempfile, wave
from pathlib import Path
try: sys.stdout.reconfigure(encoding="utf-8")
except Exception: pass
import numpy as np, cv2

HERE = Path(__file__).resolve().parent
try: LOCAL = json.loads((HERE / "local.json").read_text(encoding="utf-8"))
except Exception: LOCAL = {}
FFMPEG = LOCAL.get("ffmpeg") if LOCAL.get("ffmpeg") and os.path.exists(LOCAL.get("ffmpeg", "")) else "ffmpeg"

# 两条参考片量出来的区间（v1 When flowers open the door. / v2 Hua Xie Hua Fei Hua Man Tian.），外加一点余量
REF = {
    "duration":      (10.5, 11.5, "10.70 / 11.27 s"),
    "first_fg":      (0.0, 1.5, "0.97 / 0.34 %"),
    "onset":         (0.0, 1.4, "1.2 / 0.2 s（第一次突然多起来：0.5 秒内涨峰值的 15%）"),
    "peak":          (10.0, 30.0, "18.1 / 22.4 %"),
    "end_vs_peak":   (0.08, 0.65, "0.50 / 0.40（只看不判：开、满一类的动词，花会留在画面里）"),
    "end_motion":    (0.0, 0.55, "0.06 / 0.48（最后 1 秒的动 / 最动时；v2 花还在飘，v1 已停）"),
    "end_flat":      (0.0, 0.10, "0.06 / 0.02（结尾 2 秒没有新东西进来）"),
    "cam_shift":     (0.0, 1.5, "0.20 / 0.38 px"),
    "d50":           (0.45, 1.6, "1.32 / 0.59 %W"),
    "speed_fly":     (10.0, 50.0, "42.7 / 30.9 %W/s（75 分位）"),
    "text_first":    (0.5, 1.0, "0.62 / 1.00（第一秒 OCR 读到的比例）"),
    "text_height":   (1.6, 3.2, "2.5 / 2.2 %W（OCR 字框高）"),
    "text_height_zh": (1.6, 4.5, "推断：汉字字框比拉丁字母高约四成（梨花宋体量出来的数）"),
    "text_touched":  (1, 1, "是 / 是（之后某时刻读不全）"),
    "lufs":          (-16.5, -12.0, "-15.4 / -13.0 LUFS"),
    "true_peak":     (-99.0, -1.0, "交片要求 ≤ -1 dBTP（参考 -2.6 / 0.0）"),
    "fade":          (10.0, 99.0, "19.4 / 12.3 dB（最后 0.5 秒比中位低）"),
}

def probe(path):
    cap = cv2.VideoCapture(str(path)); fps = cap.get(cv2.CAP_PROP_FPS) or 30
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT)); W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    cap.release(); return dict(fps=fps, frames=n, width=W, height=H, duration=n / fps)

def frames(path, step=0.1, scale=0.5):
    """按 step 秒取帧（缩到 scale），返回 [(t, bgr)]。"""
    cap = cv2.VideoCapture(str(path)); fps = cap.get(cv2.CAP_PROP_FPS) or 30; out = []; i = 0; nxt = 0.0
    while True:
        ok, f = cap.read()
        if not ok: break
        t = i / fps
        if t + 1e-6 >= nxt:
            out.append((t, cv2.resize(f, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale != 1 else f)); nxt += step
        i += 1
    cap.release(); return out

# ---------------------------------------------------------------- curve：花占画面多少、画面里动得多不多
def curve(path, quiet=False):
    fr = frames(path, 0.1, 0.5); bg = np.median(fr[0][1].reshape(-1, 3), 0)
    fg = [np.abs(f.astype(np.int16) - bg.astype(np.int16)).sum(2) > 60 for _, f in fr]
    structure = cv2.dilate(fg[0].astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)   # 第一帧就在的 = 字、线稿、物件
    ts = np.array([t for t, _ in fr]); cov = np.array([(m & ~structure).mean() for m in fg]) * 100
    pk = int(cov.argmax()); peak = float(cov.max()) or 1e-9
    # 主事件 = 第一次"突然多起来"：0.5 秒内覆盖率涨了峰值的 15% 以上（一直慢慢飘的片子没有这一下）
    onset = next((float(ts[i]) for i in range(len(ts) - 5) if cov[i + 5] - cov[i] >= 0.15 * peak), None)
    end = float(cov[ts > ts[-1] - 1.0].mean())
    # 动的能量：相邻两次取样（0.1 秒）之间变了的像素比例；结尾停在痕迹上 = 最后 1 秒动得很少
    mot = np.array([0.0] + [float((np.abs(fr[i][1].astype(np.int16) - fr[i - 1][1].astype(np.int16)).sum(2) > 40).mean()) for i in range(1, len(fr))]) * 100
    msm = np.convolve(mot, np.ones(5) / 5, "same"); end_motion = float(mot[ts > ts[-1] - 1.0].mean()) / (float(msm.max()) or 1e-9)
    sm = np.convolve(cov, np.ones(5) / 5, "same")                      # 数"波"：明显的起伏（高出两侧谷底 25% 峰值以上）
    waves = []
    for i in range(2, len(sm) - 2):
        if sm[i] == sm[max(0, i - 8):i + 9].max() and sm[i] > 0.3 * peak:
            lo = min(sm[:i].min() if i else sm[i], sm[i:].min())
            if sm[i] - lo > 0.25 * peak and (not waves or ts[i] - waves[-1] > 1.0): waves.append(round(float(ts[i]), 1))
    last2 = [float(cov[(ts >= s0) & (ts < s0 + 1)].mean()) for s0 in (int(ts[-1]) - 1, int(ts[-1]))]
    r = dict(first_fg=round(float(fg[0].mean() * 100), 2), onset=onset, end_flat=round(abs(last2[1] - last2[0]) / peak, 3), peak=round(peak, 2), peak_t=round(float(ts[pk]), 2),
             end_motion=round(end_motion, 3), motion_per_second=[round(float(mot[(ts >= s) & (ts < s + 1)].mean()), 2) for s in range(int(ts[-1]) + 1)],
             peak_pos=round(float(ts[pk] / ts[-1]), 2), end=round(end, 2), end_vs_peak=round(end / peak, 3), waves=waves,
             structure_px=round(float(structure.mean() * 100), 2), per_second=[round(float(cov[(ts >= s) & (ts < s + 1)].mean()), 2) for s in range(int(ts[-1]) + 1)])
    if not quiet:
        print(f"第一帧画面占用 {r['first_fg']}%   花：{r['onset']}s 起（峰值 10%），{r['peak_t']}s 最满 {r['peak']}%（在片长 {r['peak_pos']:.0%} 处），"
              f"最后 1 秒 {r['end']}%（峰值的 {r['end_vs_peak']:.0%}）  波峰 {r['waves']}；最后 1 秒的动 = 最动时的 {r['end_motion']:.0%}")
        print("  每秒：", r["per_second"])
    return r, ts, cov

# ---------------------------------------------------------------- still：镜头动没动
def still(path, quiet=False):
    fr = frames(path, 0.5, 1.0); bg = np.median(fr[0][1].reshape(-1, 3), 0)
    m0 = (np.abs(fr[0][1].astype(np.int16) - bg.astype(np.int16)).sum(2) > 60)
    if m0.sum() < 200:
        if not quiet: print("第一帧里没有可盯的静止物（字、线稿），量不了镜头")
        return dict(cam_shift=None, kept=None)
    ys, xs = np.nonzero(m0); y0, y1, x0, x1 = max(0, ys.min() - 40), ys.max() + 40, max(0, xs.min() - 40), xs.max() + 40
    ref = m0[y0:y1, x0:x1].astype(np.float32); shifts = []; kept = []
    for t, f in fr[1:]:
        m = (np.abs(f.astype(np.int16) - bg.astype(np.int16)).sum(2) > 60)[y0:y1, x0:x1].astype(np.float32)
        (dx, dy), resp = cv2.phaseCorrelate(ref, m); shifts.append((t, math.hypot(dx, dy), resp)); kept.append((ref.astype(bool) & m.astype(bool)).sum() / ref.sum())
    good = [s for t, s, rsp in shifts if rsp > 0.15]
    r = dict(cam_shift=round(float(np.max(good)), 2) if good else None, kept_median=round(float(np.median(kept)), 2),
             track=[(round(t, 1), round(s, 2), round(rsp, 2)) for t, s, rsp in shifts])
    if not quiet:
        print(f"第一帧的字和线稿：整片最大偏移 {r['cam_shift']} px（参考 < 0.8）；它们中位还有 {r['kept_median']:.0%} 留在原位（被花盖住会降）")
    return r

# ---------------------------------------------------------------- blobs：数量、大小、速度
def blobs(path, quiet=False, win=1.0):
    meta = probe(path); W = meta["width"]; fr = frames(path, 1 / meta["fps"], 0.5); Wd = W * 0.5
    bg = np.median(fr[0][1].reshape(-1, 3), 0); light = bg.sum() > 600
    fgs = [np.abs(f.astype(np.int16) - bg.astype(np.int16)).sum(2) > 60 for _, f in fr[::3]]
    structure = cv2.dilate((np.mean(fgs, 0) >= 0.7).astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
    rows = []; prev = None
    for t, f in fr:
        m = (np.abs(f.astype(np.int16) - bg.astype(np.int16)).sum(2) > 60) & ~structure
        n, lab, st, cen = cv2.connectedComponentsWithStats(m.astype(np.uint8), 8)
        keep = st[1:, cv2.CC_STAT_AREA] >= 3; c = cen[1:][keep]; a = st[1:, cv2.CC_STAT_AREA][keep]; sp = []
        if prev is not None and len(c) and len(prev[0]):
            for p, ar in zip(c, a):
                d = np.hypot(*(prev[0] - p).T); j = d.argmin()
                if d[j] < 0.04 * Wd and 0.5 < ar / max(1, prev[1][j]) < 2: sp.append(d[j] * meta["fps"] / Wd * 100)
        rows.append(dict(t=t, n=len(c), d=np.sqrt(4 * a / np.pi) / Wd * 100, sp=np.array(sp))); prev = (c, a)
    out = []; t = 0.0
    while t < meta["duration"] - 1e-6:
        R = [r for r in rows if t <= r["t"] < t + win]; d = np.concatenate([r["d"] for r in R]) if R else np.array([])
        sp = np.concatenate([r["sp"] for r in R]) if R else np.array([]); mv = sp > 1.0
        out.append(dict(t=round(t, 1), count=int(np.median([r["n"] for r in R])) if R else 0, d50=round(float(np.median(d)), 2) if len(d) else None,
                        moving=round(float(mv.mean()), 2) if len(sp) else None, speed50=round(float(np.median(sp[mv])), 1) if mv.any() else 0.0))
        t += win
    busy = [o for o in out if o["count"] >= 0.3 * max(o2["count"] for o2 in out)] or out
    allsp = [o["speed50"] for o in busy if o["speed50"]]
    tail = [r for r in rows if r["t"] > meta["duration"] - 1.5]; tsp = np.concatenate([r["sp"] for r in tail]) if tail else np.array([])
    r = dict(table=out, d50=round(float(np.median([o["d50"] for o in busy if o["d50"]])), 2) if busy else None,
             speed_fly=round(float(np.percentile(allsp, 75)), 1) if allsp else 0.0,
             speed_end=round(float(np.median(tsp[tsp > 1.0])), 1) if (tsp > 1.0).any() else 0.0,
             moving_end=round(float((tsp > 1.0).mean()), 2) if len(tsp) else None, max_count=max(o["count"] for o in out))
    if not quiet:
        print("  t   数量  直径中位%W  在动  速度中位%W/s")
        for o in out: print(f"{o['t']:5.1f} {o['count']:5d}  {o['d50'] or 0:6.2f}   {o['moving'] or 0:5.2f}  {o['speed50']:6.1f}")
        print(f"飞的时候速度（75 分位）{r['speed_fly']}%W/s；最后 1.5 秒还在动的 {r['moving_end']}，速度中位 {r['speed_end']}%W/s")
    return r

# ---------------------------------------------------------------- text：读不读得到、有没有被碰到
CJK = re.compile(r"[一-鿿]")
def norm(s): return re.sub(r"[^a-z一-鿿]", "", s.lower())     # 英文按字母比，汉字按字比（屏上的字可以是中文）
def text(path, want, quiet=False):
    from rapidocr_onnxruntime import RapidOCR
    import difflib
    ocr = RapidOCR(); meta = probe(path); cap = cv2.VideoCapture(str(path)); res = []
    for t in np.arange(0.0, meta["duration"] - 0.05, 0.5):
        cap.set(cv2.CAP_PROP_POS_FRAMES, int(round(t * meta["fps"]))); ok, f = cap.read()
        if not ok: break
        out, _ = ocr(f); got = " ".join(x[1] for x in (out or []))
        score = difflib.SequenceMatcher(None, norm(want), norm(got)).ratio()
        hs = [abs(x[0][3][1] - x[0][0][1]) for x in (out or []) if difflib.SequenceMatcher(None, norm(x[1]), norm(want)).ratio() > 0.3 or len(norm(x[1])) > 4]
        res.append((round(float(t), 1), round(score, 2), round(float(np.median(hs)) / meta["width"] * 100, 2) if hs else None))
    first = max(s for t, s, _ in res if t <= 1.0)
    rs = [s for _, s, _ in res]; h = [x for _, _, x in res if x]
    r = dict(first_second=first, min_later=min(rs[2:]) if len(rs) > 2 else None, touched=bool(len(rs) > 2 and min(rs[2:]) < 0.9 * max(rs)),
             height_pct=round(float(np.median(h)), 2) if h else None, track=res)
    if not quiet:
        print(f"第一秒读到 {first:.0%}；之后最低 {r['min_later']:.0%}（低于最高的九成 = 字被世界碰到了：{'是' if r['touched'] else '否'}）；字高约 {r['height_pct']}%W")
        print("  每 0.5 秒（时刻, 读到比例, 字高%W）：", res)
    return r

# ---------------------------------------------------------------- audio
def audio(path, quiet=False):
    p = subprocess.run([FFMPEG, "-hide_banner", "-nostats", "-i", str(path), "-af", "ebur128=peak=true", "-f", "null", "-"], capture_output=True, text=True, encoding="utf-8", errors="ignore").stderr
    I = re.findall(r"I:\s+(-?[\d.]+) LUFS", p); TP = re.findall(r"Peak:\s+(-?[\d.]+) dBFS", p)
    if not I:
        if not quiet: print("没有音轨")
        return dict(lufs=None, true_peak=None, fade=None)
    with tempfile.TemporaryDirectory() as td:
        wav = os.path.join(td, "a.wav")
        subprocess.run([FFMPEG, "-v", "error", "-y", "-i", str(path), "-vn", "-ac", "1", "-ar", "22050", wav], check=True)
        w = wave.open(wav); x = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768; sr = w.getframerate(); w.close()
    hop = int(sr * 0.05); rms = np.array([np.sqrt((x[i:i + hop] ** 2).mean() + 1e-12) for i in range(0, len(x) - hop, hop)]); db = 20 * np.log10(rms)
    first = next((i * 0.05 for i, v in enumerate(db) if v > db.max() - 40), None)
    fade = float(np.median(db) - db[-10:].mean())
    r = dict(lufs=float(I[-1]), true_peak=float(TP[-1]) if TP else None, fade=round(fade, 1), first_sound=round(first, 2) if first is not None else None,
             per_second=[round(float(db[int(s / 0.05):int((s + 1) / 0.05)].mean()), 1) for s in range(int(len(db) * 0.05))])
    if not quiet: print(f"综合响度 {r['lufs']} LUFS，峰值 {r['true_peak']} dBTP，第一声 {r['first_sound']}s，结尾最后 0.5 秒比中位低 {r['fade']} dB\n  每秒响度：{r['per_second']}")
    return r

# ---------------------------------------------------------------- sheet
def sheet(path, step=0.5, out=None):
    from PIL import Image, ImageDraw, ImageFont
    fr = frames(path, step, 0.25); cols = 8; tw = fr[0][1].shape[1]; th = fr[0][1].shape[0]; rows = math.ceil(len(fr) / cols)
    S = Image.new("RGB", (cols * tw, rows * th), (20, 20, 20)); d = ImageDraw.Draw(S)
    try: f = ImageFont.truetype("C:/Windows/Fonts/consolab.ttf", 16)
    except Exception: f = ImageFont.load_default()
    for i, (t, im) in enumerate(fr):
        x, y = (i % cols) * tw, (i // cols) * th; S.paste(Image.fromarray(cv2.cvtColor(im, cv2.COLOR_BGR2RGB)), (x, y))
        d.rectangle([x, y, x + 46, y + 20], fill=(0, 0, 0)); d.text((x + 3, y + 2), f"{t:.1f}", font=f, fill=(255, 230, 0))
    out = out or str(Path(path).with_suffix("")) + "_sheet.jpg"; S.save(out, quality=85); print(out); return out

# ---------------------------------------------------------------- report
def verdict(key, v):
    if v is None: return "量不了"
    lo, hi, _ = REF[key]; return "区间内" if lo <= v <= hi else "**偏差**"
def report(path, want=None, outdir=None):
    meta = probe(path); outdir = Path(outdir or Path(path).parent); outdir.mkdir(parents=True, exist_ok=True)
    print(f"== {path}  {meta['width']}×{meta['height']}  {meta['fps']:.0f}fps  {meta['duration']:.2f}s")
    c, ts, cov = curve(path); s = still(path); b = blobs(path, quiet=True); a = audio(path); tx = text(path, want, quiet=False) if want else None
    rows = [("时长 s", "duration", round(meta["duration"], 2)), ("第一帧画面占用 %", "first_fg", c["first_fg"]), ("动起来（峰值 10%）s", "onset", c["onset"]),
            ("新东西覆盖率峰值 %", "peak", c["peak"]), ("结尾的动 / 最动时", "end_motion", c["end_motion"]), ("结尾 2 秒起伏 / 峰值", "end_flat", c["end_flat"]),
            ("镜头偏移 px", "cam_shift", s.get("cam_shift")), ("花的直径中位 %W", "d50", b["d50"]), ("飞的速度 %W/s", "speed_fly", b["speed_fly"])]
    if tx: rows += [("第一秒读到字", "text_first", tx["first_second"]), ("字高 %W", "text_height_zh" if CJK.search(want or "") else "text_height", tx["height_pct"]), ("字被世界碰到", "text_touched", int(tx["touched"]))]
    rows += [("综合响度 LUFS", "lufs", a.get("lufs")), ("峰值 dBTP", "true_peak", a.get("true_peak")), ("结尾淡出 dB", "fade", a.get("fade"))]
    md = [f"# 量具报告：{Path(path).name}", "", f"{meta['width']}×{meta['height']}，{meta['fps']:.0f}fps，{meta['duration']:.2f}s", "",
          "| 指标 | 这条片 | 参考片 | 判定 |", "|---|---|---|---|"]
    for name, key, v in rows: md.append(f"| {name} | {v} | {REF[key][2]} | {verdict(key, v)} |")
    md += ["", f"- 高潮位置：片长的 {c['peak_pos']:.0%}（参考 82% / 25%，按动词定，不判）；波峰 {c['waves']}（参考：v1 两波，v2 一波后转落水）",
           f"- 结尾 / 峰值（覆盖率）：{c['end_vs_peak']}（参考 {REF['end_vs_peak'][2]}）", f"- 每秒的动：{c['motion_per_second']}",
           f"- 每秒花的占用：{c['per_second']}", f"- 最多同屏 {b['max_count']} 团花；最后 1.5 秒还在动的比例 {b['moving_end']}（参考 v1 0.17）"]
    if s.get("kept_median") is not None: md += [f"- 第一帧里的字和线稿，中位还有 {s['kept_median']:.0%} 留在原位"]
    bad = [n for n, k, v in rows if verdict(k, v) == "**偏差**"]
    md += ["", f"偏差 {len(bad)} 项：{'、'.join(bad) if bad else '无'}"]
    (outdir / "metrics.md").write_text("\n".join(md), encoding="utf-8")
    # 曲线图
    img = np.full((260, 1000, 3), 24, np.uint8); dur = ts[-1] or 1; mx = max(cov.max(), 1e-6)
    pts = np.stack([40 + ts / dur * 940, 230 - cov / mx * 200], 1).astype(np.int32); cv2.polylines(img, [pts], False, (80, 160, 255), 2, cv2.LINE_AA)
    for k in range(int(dur) + 1):
        x = int(40 + k / dur * 940); cv2.line(img, (x, 20), (x, 232), (60, 60, 60), 1); cv2.putText(img, str(k), (x - 4, 252), cv2.FONT_HERSHEY_SIMPLEX, .4, (200, 200, 200), 1)
    cv2.putText(img, f"coverage of moving things, max {mx:.1f}%", (45, 16), cv2.FONT_HERSHEY_SIMPLEX, .45, (255, 255, 255), 1); cv2.imwrite(str(outdir / "metrics_curve.png"), img)
    print("\n".join(md[4:])); print(f"→ {outdir / 'metrics.md'}、metrics_curve.png")
    return dict(meta=meta, curve=c, still=s, blobs=b, audio=a, text=tx)

if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) < 2: sys.exit(__doc__)
    cmd, path = a[0], a[1]; opt = lambda k: a[a.index(k) + 1] if k in a else None
    if cmd == "report": report(path, opt("--text"), opt("--out"))
    elif cmd == "curve": curve(path)
    elif cmd == "still": still(path)
    elif cmd == "blobs": blobs(path)
    elif cmd == "text": text(path, a[2])
    elif cmd == "audio": audio(path)
    elif cmd == "sheet": sheet(path, float(opt("--step") or 0.5))
    else: sys.exit(__doc__)
