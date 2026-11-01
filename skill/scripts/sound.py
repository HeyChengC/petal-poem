# -*- coding: utf-8 -*-
"""petal-poem 的声音：读片子导出的 events.json，合成三层——按字面的拟音（每个物理事件一个声）、
八音盒一类的音乐（主事件之后才进）、跟着空中花多少走的底噪（风 + 沙沙）。全部代码合成，不用任何音频文件。
    python sound.py <片子目录> [--png] [--no-mux]
片子目录里要有 events.json（node render.mjs --dir <片子目录> --events 导出），可选 sound.json（这条片的声音设定，见 DEFAULT）。
输出 audio.wav（44.1 kHz 立体声，长度 = 片长，-14 LUFS，真峰值 ≤ -1.5 dBTP）；out/visual_1440.mp4 在的话顺手封成 out/film.mp4。
--png 出频谱自查图 out/sound.png：竖线是事件，看"动作声在前、音乐在主事件之后才进、底噪跟着花走、结尾淡出"。"""
import json, os, re, subprocess, sys, tempfile
from pathlib import Path
try: sys.stdout.reconfigure(encoding="utf-8")
except Exception: pass
import numpy as np, soundfile as sf
from scipy.signal import fftconvolve, resample_poly, stft, istft
from scipy.ndimage import minimum_filter1d, uniform_filter1d

SR = 44100
HERE = Path(__file__).resolve().parent
try: LOCAL = json.loads((HERE / "local.json").read_text(encoding="utf-8"))
except Exception: LOCAL = {}
FFMPEG = LOCAL.get("ffmpeg") if LOCAL.get("ffmpeg") and os.path.exists(LOCAL.get("ffmpeg", "")) else "ffmpeg"

# 这条片的声音设定（sound.json 里写的会覆盖这里）。调：明亮用大调、清冷用小调；bpm 慢；density 是音乐的疏密（0–1），按时刻插值。
# layers：跟着连续量走的声音层。kind = rustle（风 + 沙沙，跟"空中有多少花"）/ sparkle（一朵花开一个极轻的"叮"，跟"开花速度"）/ wind（只有风）。
DEFAULT = dict(key="F", mode="major", bpm=96, music_in=None, density=None, voice="musicbox", seed=3, music_gain=-17,
               layers=[dict(curve="air", kind="rustle", gain=-31)], fade=0.8, reverb=1.6, map={})
# 事件类型 → 声音。没列出的类型不出声（打印出来提醒）。事件里写 "sound": "<名字>" 可以单独指定。
MAP = {"knock": "knock", "burst": "whoosh", "push": "whoosh", "sweep": "swell", "wave": "swell_soft", "gust": "gust", "approach": "approach",
       "splash": "drop", "drop": "drop", "bloom": "bloom", "pop": "pop", "land": "tick", "chime": "chime", "swish": "swish", "scatter": "flutter"}
NOTE = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5, "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11}
SCALE = {"major": [0, 2, 4, 5, 7, 9, 11], "minor": [0, 2, 3, 5, 7, 8, 10]}
PROG = {"major": [0, 5, 3, 4], "minor": [0, 5, 2, 6]}          # 大调 I–vi–IV–V，小调 i–VI–III–VII（音级，从 0 数）
hz = lambda m: 440.0 * 2 ** ((m - 69) / 12)
db = lambda g: 10 ** (g / 20)

# ---------------------------------------------------------------- 小零件
def T(dur): return np.arange(int(max(dur, 1e-3) * SR)) / SR
def pan(y, p):                                                   # 等功率声像：p = -1 左 … 1 右
    a = (np.clip(p, -1, 1) + 1) * np.pi / 4; return np.stack([y * np.cos(a), y * np.sin(a)], 1)
def place(buf, y, t):                                            # 把一段声音（单声道或立体声）叠进总线的第 t 秒
    if y.ndim == 1: y = np.stack([y, y], 1) * 0.7071
    i = int(round(t * SR)); i0 = max(0, i); j = min(len(buf), i + len(y))
    if j > i0: buf[i0:j] += y[i0 - i:j - i]
def shaped_noise(dur, fc, bw=1.0, env=None, rng=None, color=0.0):
    """形状可变的噪声：每个时刻只留中心频率 fc(t) 附近 bw 个八度的一段（STFT 里乘一个对数频率上的钟形）。风、呼、哗都用它。"""
    rng = rng or np.random.default_rng(0); n = int(dur * SR) + 1024
    x = rng.standard_normal(n); f, tt, Z = stft(x, SR, nperseg=1024, noverlap=768)
    lf = np.log2(np.maximum(f, 20))[:, None]; c = np.log2(np.maximum(np.vectorize(fc)(tt) if callable(fc) else np.full_like(tt, fc), 20))[None, :]
    Z *= np.exp(-0.5 * ((lf - c) / (bw / 2.355)) ** 2) * (np.maximum(f, 20)[:, None] / 1000.0) ** (-color)
    _, y = istft(Z, SR, nperseg=1024, noverlap=768); y = y[:int(dur * SR)]
    if env is not None: y = y * (env(T(dur)[:len(y)]) if callable(env) else env)
    return y / (np.abs(y).max() + 1e-9)
def crackle(dur, rate, rng, lo=2000, hi=7000):
    """沙沙声：很多个极短的小碎响，rate(t) 每秒几个。叶子、花瓣擦过的质地。"""
    t = T(dur); r = np.vectorize(rate)(t) if callable(rate) else np.full_like(t, rate)
    imp = (rng.random(len(t)) < r / SR) * rng.uniform(0.2, 1.0, len(t)) * rng.choice([-1, 1], len(t))
    g = rng.standard_normal(int(0.004 * SR)) * np.exp(-np.arange(int(0.004 * SR)) / (0.0008 * SR))
    y = fftconvolve(imp, g)[:len(t)]; f, tt, Z = stft(y, SR, nperseg=512)
    Z *= ((f >= lo) & (f <= hi))[:, None]; _, y = istft(Z, SR, nperseg=512)
    y = np.pad(y, (0, max(0, len(t) - len(y))))[:len(t)]; return y / (np.abs(y).max() + 1e-9)

# ---------------------------------------------------------------- 音色：带泛音的单音
def tone(f, vel=0.5, voice="musicbox", dur=None):
    """一个音。musicbox：金属齿，起音有一下高的"叮"（5.9 倍的模态，很快消失），之后是干净的基音；
    celesta：小槌敲钢片，2、3、4 倍泛音；glass：玻璃，起音慢一点、泛音不成整数比。"""
    dec = {"musicbox": 1.5, "celesta": 1.1, "glass": 2.2}[voice] * (523.0 / f) ** 0.45
    t = T(dur or min(4.0, dec * 5)); parts = {"musicbox": [(1, 1, 1), (5.93, 0.32, 0.035), (2.0, 0.12, 0.4), (3.01, 0.05, 0.22)],
            "celesta": [(1, 1, 1), (2.0, 0.28, 0.5), (3.0, 0.08, 0.3), (4.0, 0.1, 0.18)],
            "glass": [(1, 1, 1), (2.32, 0.18, 0.5), (4.25, 0.08, 0.3), (6.63, 0.04, 0.15)]}[voice]
    y = sum(a * np.sin(2 * np.pi * f * r * t + r) * np.exp(-t / (dec * k)) for r, a, k in parts if f * r < SR * 0.45)
    att = 0.012 if voice == "glass" else 0.0015
    return vel * y * (1 - np.exp(-t / att))

# ---------------------------------------------------------------- 拟音：每个物理事件一个声
def foley(kind, e, rng):
    s = e.get("strength", 1.0); dur = e.get("dur")
    if kind == "knock":                                           # 指节敲玻璃门：两个很快衰减的共鸣 + 一下硬的起音
        t = T(0.25); y = np.sin(2 * np.pi * 190 * t) * np.exp(-t / 0.05) + 0.6 * np.sin(2 * np.pi * 460 * t) * np.exp(-t / 0.025)
        y += 0.9 * shaped_noise(0.25, 3000, 3.0, rng=rng) * np.exp(-t / 0.006); return 0.45 * s * y
    if kind == "whoosh":                                          # "呼"：一团气被推出来，音高往下走
        d = dur or 0.9; return 0.8 * s * shaped_noise(d, lambda x: 1800 * (0.25 + 0.75 * np.exp(-x / (d * 0.35))), 1.6,
                                                      env=lambda x: (1 - np.exp(-x / 0.04)) * np.exp(-x / (d * 0.33)), rng=rng, color=0.3)
    if kind in ("swell", "swell_soft"):                           # "哗"：满枝的花扫过去，宽频的一下，带沙沙
        d = dur or (1.4 if kind == "swell" else 1.0); k = 1.0 if kind == "swell" else 0.45
        env = lambda x: (1 - np.exp(-x / 0.06)) * np.exp(-x / (d * 0.4))
        y = shaped_noise(d, 2600, 2.6, env=env, rng=rng) + 0.7 * crackle(d, lambda x: 900 * np.exp(-x / (d * 0.4)), rng) * env(T(d))
        return 0.6 * k * s * y
    if kind == "approach":                                        # 风由远到近：越来越响、越来越亮，到点一下收住（接主事件）
        d = dur or 0.7; env = lambda x: np.where(x < d, np.clip(x / d, 0, 1) ** 2.2, np.exp(-(x - d) / 0.12))
        return 0.6 * s * shaped_noise(d + 0.4, lambda x: 500 + 1400 * np.clip(x / d, 0, 1) ** 1.5, 1.6, env=env, rng=rng, color=0.25)
    if kind == "bloom":                                           # 一下子开满：很轻的"噗"（花瓣把空气推开）+ 一点低的托
        d = dur or 0.9; t = T(d)
        air = shaped_noise(d, lambda x: 2400 + 1600 * np.exp(-x / 0.15), 2.2, env=lambda x: (1 - np.exp(-x / 0.015)) * np.exp(-x / 0.22), rng=rng)
        return s * (0.5 * air + 0.3 * np.sin(2 * np.pi * 95 * t) * np.exp(-t / 0.07) * (1 - np.exp(-t / 0.003)))
    if kind == "gust":                                            # 一阵风：起、满、落，中心频率跟着鼓起来
        d = dur or 1.0; env = lambda x: np.sin(np.pi * np.clip(x / d, 0, 1)) ** 2
        return 0.55 * s * shaped_noise(d, lambda x: 420 + 700 * np.sin(np.pi * np.clip(x / d, 0, 1)), 1.4, env=env, rng=rng, color=0.2)
    if kind == "swish":                                           # 扇子、袖子挥过去：短、亮的"唰"
        d = dur or 0.35; return 0.8 * s * shaped_noise(d, lambda x: 900 + 3000 * np.sin(np.pi * np.clip(x / d, 0, 1)), 1.2,
                                                       env=lambda x: np.sin(np.pi * np.clip(x / d, 0, 1)) ** 1.5, rng=rng)
    if kind == "drop":                                            # 落水的"叮"：水泡的共鸣，音高往上扬
        f0 = e.get("f", 1150 * 2 ** rng.uniform(-0.3, 0.3)); t = T(0.6)
        f = f0 * (1 + 0.45 * (1 - np.exp(-t / 0.03))); ph = 2 * np.pi * np.cumsum(f) / SR
        y = np.sin(ph) * np.exp(-t / 0.16) + 0.25 * np.sin(2.76 * ph) * np.exp(-t / 0.05)
        y += 0.35 * np.sin(2 * np.pi * 260 * t) * np.exp(-t / 0.018); return 0.7 * s * y * (1 - np.exp(-t / 0.001))
    if kind == "pop":                                             # 花开的"啵"：很轻、很短，往下滑一点
        f0 = e.get("f", 1400 * 2 ** rng.uniform(-0.6, 0.6)); t = T(0.12); f = f0 * (1 - 0.25 * (1 - np.exp(-t / 0.02)))
        return 0.35 * s * np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.028) * (1 - np.exp(-t / 0.0008))
    if kind == "tick":                                            # 轻轻落定
        t = T(0.05); return 0.12 * s * shaped_noise(0.05, 3500, 1.5, rng=rng) * np.exp(-t / 0.006)
    if kind == "flutter":                                         # 一群小东西四散：一阵很密、很快稀掉的扑簌
        d = dur or 1.2; return 0.5 * s * crackle(d, lambda x: 1400 * np.exp(-x / (d * 0.3)), rng, 1500, 6000)
    if kind == "chime":                                           # 钉在某个时刻的一个乐音（比如"转"的那一下）
        return 0.6 * s * tone(hz(e.get("midi", 84)), 1.0, e.get("voice", "musicbox"))
    raise ValueError(f"不认识的声音：{kind}")

# ---------------------------------------------------------------- 音乐：慢、亮、带泛音的单音，疏密跟着片子走
def music(cfg, start, dur, rng):
    """三层：分解和弦（八分音符一路往上走再下来，最密）、旋律（两小节一句，先上后下，强拍落和弦音）、低音（每小节根音和五音）。
    density 是 [[秒, 0–1], ...]，按时刻插值，控制分解和弦和旋律出不出；默认：进来时中等、后果最满的时候最密、痕迹段变稀。"""
    out = np.zeros((int(dur * SR) + SR * 5, 2)); beat = 60 / cfg["bpm"]; root = NOTE[cfg["key"]]; mode = cfg["mode"]
    sc = SCALE[mode]; d2m = lambda d, base: base + root + 12 * (d // 7) + sc[d % 7]
    dens = cfg["density"] or [[start, 0.6], [start + (dur - start) * 0.6, 0.95], [dur - 1.6, 0.35]]
    dfun = lambda t: float(np.interp(t, [p[0] for p in dens], [p[1] for p in dens]))
    prog = PROG[mode]; n_bars = int(np.ceil((dur - 0.9 - start) / (4 * beat))); notes = []; mel = 9
    ARP = [0, 1, 2, 3, 4, 3, 2, 1]                                                                       # 和弦里第几个音（往上 1-3-5-8-10 再下来）
    for b in range(n_bars):
        chord = [prog[b % 4] + k for k in (0, 2, 4)]; ct = [c + 7 * o for o in (0, 1, 2) for c in chord]  # 和弦音（跨三个八度）
        phrase_up = b % 2 == 0
        for s in range(8):
            t = start + (b * 8 + s) * beat / 2
            if t > dur - 0.9: break
            d = dfun(t)
            if s in (0, 4) and d > 0.25: notes.append((t, d2m(chord[0] if s == 0 else chord[2], 36 + 12), 0.30 if s == 0 else 0.18))
            if rng.random() < 0.25 + 0.75 * d:                                                           # 分解和弦
                k = ARP[s]; notes.append((t, d2m(chord[k % 3] + 7 * (k // 3), 60), 0.20 + 0.08 * rng.random()))
            if s in (0, 2, 3, 4, 6) and rng.random() < (0.9 if s in (0, 4) else 0.25 + 0.6 * d):        # 旋律：强拍落和弦音，弱拍一级一级走
                if s in (0, 4): cands = [c for c in ct if 7 <= c <= 18]; target = mel + (2 if phrase_up else -2)
                else: cands = [mel - 1, mel + 1]; target = mel + (1 if phrase_up else -1)
                cands = [c for c in cands if 7 <= c <= 18] or [mel]; mel = min(cands, key=lambda c: abs(c - target) + rng.random() * 1.5)
                notes.append((t, d2m(mel, 60), 0.50 + 0.18 * rng.random()))
    end_t = min(dur - 0.95, start + n_bars * 4 * beat)                                                  # 收在主和弦上，在淡出里响完
    for k, v in ((14, 0.5), (9, 0.25), (7, 0.25)): notes.append((end_t, d2m(k, 60), v))
    notes.append((end_t, d2m(0, 48), 0.3))
    for t, m, v in notes:
        y = tone(hz(m), v, cfg["voice"]); place(out, pan(y, np.clip((m - 72) / 24, -0.6, 0.6) + rng.uniform(-0.15, 0.15)), t + abs(rng.normal(0, 0.008)))
    return out[:int(dur * SR)], notes

# ---------------------------------------------------------------- 跟着连续量走的声音层
def layer(L, curve, fps, dur, cfg, rng):
    c = np.asarray(curve, float); c = c / (c.max() + 1e-9); t = T(dur); kind = L.get("kind", "rustle")
    a = np.clip(uniform_filter1d(np.interp(t, np.arange(len(c)) / fps, c), int(0.15 * SR)), 0, None) ** 0.6
    out = np.zeros((len(t), 2))
    if kind in ("rustle", "wind"):                                # 风 + 沙沙：左右各一份独立的噪声，听起来宽
        for ch in (0, 1):
            r = np.random.default_rng(rng.integers(1 << 30))
            wind = shaped_noise(dur, lambda x: 380 + 120 * np.sin(x * 0.9 + ch), 1.8, rng=r, color=0.4)
            rus = crackle(dur, lambda x: 60 + 700 * float(np.interp(x, t[::441], a[::441])), r) if kind == "rustle" else 0
            out[:, ch] = (wind[:len(t)] * 0.8 + L.get("rustle", 0.6) * (rus[:len(t)] if kind == "rustle" else 0)) * a
        return out
    if kind == "sparkle":                                         # 一朵花开一个"叮"：调内五声音阶的高音，极短；开得越密叮得越密（封顶）
        root = NOTE[cfg["key"]]; five = [0, 2, 4, 7, 9] if cfg["mode"] == "major" else [0, 3, 5, 7, 10]
        pitches = [m for m in (84 + root + 12 * o + k for o in (-1, 0, 1) for k in five) if 76 <= m <= 100]
        rate = L.get("cap", 90) * np.clip(np.asarray(curve, float) / (max(curve) + 1e-9), 0, 1) ** L.get("curve_pow", 0.6); acc = 0.0
        for i in range(len(rate) - 1):
            acc += rate[i] / fps
            while acc >= 1:
                acc -= 1; d = rng.uniform(0.04, 0.12); tt = T(d * 5); f = hz(rng.choice(pitches))
                y = np.sin(2 * np.pi * f * tt) * np.exp(-tt / d) * (1 - np.exp(-tt / 0.0008)) * rng.uniform(0.35, 1.0)
                place(out, pan(y, rng.uniform(-0.8, 0.8)), (i + rng.random()) / fps)
        return out
    raise ValueError(f"不认识的声音层：{kind}")

# ---------------------------------------------------------------- 混响：合成的指数衰减脉冲响应（高频衰得快）
def reverb(x, rt60=1.6, wet=0.2, seed=9):
    r = np.random.default_rng(seed); n = int(rt60 * 1.4 * SR); t = np.arange(n) / SR; ir = np.zeros((n, 2))
    for ch in (0, 1):
        bright = r.standard_normal(n) * np.exp(-6.91 * t / (rt60 * 0.45))
        dark = uniform_filter1d(r.standard_normal(n), 12) * np.exp(-6.91 * t / rt60) * 2.5
        ir[:, ch] = (bright + dark) * (1 - np.exp(-t / 0.008))
    ir /= np.sqrt((ir ** 2).sum(0)); y = np.stack([fftconvolve(x[:, c], ir[:, c])[:len(x)] for c in (0, 1)], 1)
    return x * (1 - wet) + y * wet * 1.4

# ---------------------------------------------------------------- 母带：淡出、响度、真峰值
def loudness(x):
    with tempfile.TemporaryDirectory() as td:
        p = os.path.join(td, "m.wav"); sf.write(p, x, SR, subtype="FLOAT")
        e = subprocess.run([FFMPEG, "-hide_banner", "-nostats", "-i", p, "-af", "ebur128=peak=true", "-f", "null", "-"], capture_output=True, text=True, encoding="utf-8", errors="ignore").stderr
    I = re.findall(r"I:\s+(-?[\d.]+) LUFS", e); P = re.findall(r"Peak:\s+(-?[\d.]+) dBFS", e)
    return float(I[-1]), float(P[-1]) if P else 0.0
def limit(x, ceil_db=-1.6):
    up = np.abs(resample_poly(x, 4, 1, axis=0)).max(1); pk = up[:len(x) * 4].reshape(-1, 4).max(1)[:len(x)]
    need = np.minimum(1, db(ceil_db) / np.maximum(pk, 1e-9)); g = minimum_filter1d(need, int(0.004 * SR) * 2 + 1)
    g = uniform_filter1d(g, int(0.003 * SR)); return x * np.minimum(g, 1)[:, None]
def master(x, fade, target=-14.0):
    n = int(fade * SR); x[-n:] *= (np.cos(np.linspace(0, np.pi, n)) * 0.5 + 0.5)[:, None] ** 1.5; x[:int(0.01 * SR)] *= np.linspace(0, 1, int(0.01 * SR))[:, None]
    for _ in range(3):
        I, P = loudness(x); x = limit(x * db(target - I))
    I, P = loudness(x); return x, I, P

# ---------------------------------------------------------------- 自查图
def png(x, events, music_in, path, dur):
    from PIL import Image, ImageDraw, ImageFont
    import librosa
    m = x.mean(1); S = librosa.feature.melspectrogram(y=m, sr=SR, n_fft=2048, hop_length=441, n_mels=128, fmax=12000)
    D = librosa.power_to_db(S, ref=S.max()); D = np.clip((D + 70) / 70, 0, 1)[::-1]
    W, Hs = int(dur * 100), 256; img = np.zeros((Hs + 110, W, 3), np.uint8)
    col = np.stack([np.clip(D * 3, 0, 1), np.clip(D * 3 - 1, 0, 1), np.clip(D * 3 - 2, 0, 1) * 0.7 + D * 0.3], -1)
    img[:Hs] = (np.array(Image.fromarray((col * 255).astype(np.uint8)).resize((W, Hs))))
    rms = np.sqrt(uniform_filter1d(m ** 2, 2205)[::441][:W] + 1e-12); rd = np.clip((20 * np.log10(rms) + 60) / 60, 0, 1)
    im = Image.fromarray(img); g = ImageDraw.Draw(im)
    try: f = ImageFont.truetype("C:/Windows/Fonts/consola.ttf", 12)
    except Exception: f = ImageFont.load_default()
    g.line([(i, Hs + 100 - rd[i] * 90) for i in range(len(rd))], fill=(120, 200, 255), width=2)
    for s in range(int(dur) + 1): g.line([(s * 100, Hs), (s * 100, Hs + 110)], fill=(70, 70, 70)); g.text((s * 100 + 2, Hs + 96), str(s), font=f, fill=(180, 180, 180))
    for i, e in enumerate(events):
        xx = int(e["t"] * 100); g.line([(xx, 0), (xx, Hs)], fill=(255, 255, 255) if e.get("main") else (90, 255, 140)); g.text((xx + 2, 2 + (i % 6) * 12), e["type"], font=f, fill=(255, 255, 255))
    if music_in is not None: g.line([(int(music_in * 100), 0), (int(music_in * 100), Hs)], fill=(255, 120, 200), width=2); g.text((int(music_in * 100) + 2, Hs - 14), "music", font=f, fill=(255, 120, 200))
    im.save(path); return path

# ---------------------------------------------------------------- 总装
def main(d, want_png=False, mux=True):
    d = Path(d); ev = json.loads((d / "events.json").read_text(encoding="utf-8")); cfg = json.loads(json.dumps(DEFAULT))
    if (d / "sound.json").exists():
        user = json.loads((d / "sound.json").read_text(encoding="utf-8"))
        if "bed" in user: user.setdefault("layers", [dict(kind="rustle", **user.pop("bed"))])      # 旧写法 bed → 一个 rustle 层
        cfg.update(user)
    dur = float(ev["duration"]); fps = ev["fps"]; events = ev["events"]; rng = np.random.default_rng(cfg["seed"]); n = int(round(dur * SR))
    mains = [e["t"] for e in events if e.get("main")] or [e["t"] for e in events if e["type"] in ("burst", "sweep", "push")]
    start = cfg["music_in"] if cfg["music_in"] is not None else ((mains[0] + 0.15) if mains else 0.8)
    fol = np.zeros((n, 2)); silent = set(); kinds = {}
    for e in events:
        k = e.get("sound") or cfg["map"].get(e["type"]) or MAP.get(e["type"])
        if not k: silent.add(e["type"]); continue
        y = foley(k, e, rng) * db(e.get("gain", 0)); place(fol, pan(y, e.get("x", 0)), e["t"]); kinds[k] = kinds.get(k, 0) + 1
    mus, notes = music(cfg, start, dur, rng)
    fit = lambda y: np.pad(y, ((0, max(0, n - len(y))), (0, 0)))[:n]
    b = np.zeros((n, 2)); used = []
    for L in cfg["layers"]:
        if L.get("curve") not in ev.get("curves", {}): continue
        y = fit(layer(L, ev["curves"][L["curve"]], fps, dur, cfg, rng)) * db(L.get("gain", -30) + 14)
        b += reverb(y, cfg["reverb"] * 0.7, 0.25) if L.get("kind") == "sparkle" else y; used.append(f"{L.get('kind')}←{L['curve']}")
    x = reverb(fol, cfg["reverb"] * 0.6, 0.18) + reverb(fit(mus) * db(cfg["music_gain"] + 14), cfg["reverb"], 0.3) + b
    x, I, P = master(x, cfg["fade"])
    sf.write(d / "audio.wav", x.astype(np.float32), SR, subtype="PCM_16")
    print(f"audio.wav：{dur:.2f}s，{I:.1f} LUFS，峰值 {P:.1f} dBTP；音乐 {start:.2f}s 进（{len(notes)} 个音，{cfg['key']} {cfg['mode']}，{cfg['bpm']} bpm，{cfg['voice']}）")
    print(f"  拟音：{kinds or '无'}" + (f"；没有声音的事件类型：{sorted(silent)}" if silent else ""))
    print(f"  声音层：{'、'.join(used) or '无（片子没导出对应的连续量）'}")
    if want_png: print("  自查图 →", png(x, events, start, d / "out" / "sound.png", dur))
    vis = d / "out" / "visual_1440.mp4"
    if mux and vis.exists():
        subprocess.run([FFMPEG, "-v", "error", "-y", "-i", str(vis), "-i", str(d / "audio.wav"), "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-shortest", str(d / "out" / "film.mp4")], check=True)
        print("  已封进", d / "out" / "film.mp4")

if __name__ == "__main__":
    a = sys.argv[1:]
    if not a: sys.exit(__doc__)
    (Path(a[0]) / "out").mkdir(exist_ok=True); main(a[0], "--png" in a, "--no-mux" not in a)
