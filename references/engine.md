# 引擎：film.js 怎么写

`petal.js` 只给词汇，不给画面。每条片的 `film.js` 自己搭世界、写物理、排事件。完整的例子看 `examples\lihua\film.js`（228 行）。

## 页面契约（render.mjs 靠它）

- `window.ready`：Promise，字体、贴图都准备好了再 resolve。
- `window.seek(t)`：画出第 t 秒那一帧，可以返回 Promise。**同一个 t 永远画出同一帧**：不用 Date、requestAnimationFrame、CSS 动画、没种子的 Math.random。
- 物理用固定步长从 0 秒算起（`Sim` 帮你存档，随便跳到哪一秒结果都一样）。
- `timeline.json`：`{"duration": 11, "fps": 30, "aspect": "3:4", "height": 1440}`。

## 词汇

| 名字 | 用法 | 什么时候用 |
|---|---|---|
| `stage({bg, fov, pos, lookAt, ortho})` | 返回 `{scene, camera, renderer}`；颜色按 sRGB 原样输出 | 每条片一次。字躺地上时相机要往下看（俯 9–16°，fov 43–50） |
| `rng(seed)` | 有种子的随机数，带 `.range(a,b)` `.gauss()` | 所有随机 |
| `spring(t, {t0, from, to, freq, zeta, v0})` | 阻尼弹簧；zeta < 1 过冲再回 | 门被冲开、枝甩进来、花苞开到 1 |
| `smooth / ease / clamp / lerp / noise3` | 小工具 | |
| `Sim({init, step, dt, every})` | `sim.at(t)` 返回第 t 秒的状态 | 花被吹、落、堆这类要积分的物理 |
| `flowerTexture({petals, petalW, center, rows, seed, halo})` | 程序画一朵花的贴图（红 = 花瓣、绿 = 花心、蓝 = 光晕/花药） | 每种花一张 |
| `new Flowers({count, map, glow, halo, face})` | 一批花一次画完。每帧 `begin()` → 按远近排序 `add(p, q, s, c, cc, alpha, blur)` → `commit()` | 所有花。`face:false` 在空间里翻（侧过来变细椭圆），`face:true` 贴纸 |
| `quat` | 四元数：绕轴转、从欧拉角 | 花的朝向 |
| `textTexture(lines, {font, emPx, color, bold})` | 把字画成贴图 | 诗和署名分两张（字号不同） |
| `floorText(tt, {at, emWorld, angle})` | 字平放在地上 | angle 正值 = 字往 +x、+z 读，屏上左高右低（左远右近） |
| `polyline / fatLine / rectFrame` | 细线稿、粗线、双线框（玻璃厚度） | 门、窗、容器 |
| `LineSegments2` + `LineMaterial`（`lib/lines/`） | 很多段粗细不同的线一次画完 | 树枝（梨花用它画整排树） |
| `branchTexture({W, H, root, dir, len, width, depth, color})` | 剪影枝的贴图 | 枝从画外扫进来（**还没在成片里验证过**） |
| `Water({W, H, bg, text, ...})` | 正交舞台的水面，`drop(x,y,t,strength)` 起涟漪、折射字 | 落水（**还没在成片里验证过**，第一次用先出帧条看） |
| `event(t, type, {main, x, gain, dur, sound})` | 登记一个物理事件，声音读它 | 每个"有声的动作"一条；主事件写 `main:true` |
| `curve(name, fn)` | 连续量，导出时逐帧采样 | `air`（空中有多少花）→ 风沙沙；`bloom`（开花速度）→ 一朵一"叮" |

事件 type → 声音：`knock` 敲、`burst/push` 呼地冲出、`sweep/wave` 涌、`gust` 一阵风、`approach` 风由远到近、`bloom` 开花"噗"、`pop`、`drop/splash` 落水、`land` 落地、`chime`、`swish`、`scatter`。没列的 type 不出声（sound.py 会打印提醒）。

## 写法

- 文件顶上一段注释：这条片演的是什么。然后按"颜色 → 相机 → 世界（物件）→ 时间表 → 花 → 字 → 事件和连续量"排。
- **时间表写成函数**，画面和声音都从它取。梨花例：`front1(s, row)` = 第一阵风扫到沿排第 s 米那棵树的时刻；`GUST = {t0, near, t1}` = 回风。
- 风看不见，用"扫到哪、哪就动"的波前演。
- 开花：花苞（大小 0.3、淡粉）→ 弹簧过冲开到 1；最近的一棵 0.15 秒内开满才有"忽"。
- 景深：离对焦面远的花 `blur` 加大、`alpha` 减小（全糊就看不清是什么了）。
- 远处的东西往底色里退（混底色），不要变灰。

## 坑

- `LineMaterial` 的线宽数组要覆盖所有层数；少一个 = 线宽 undefined = 1 米宽，画面一团黑。
- 字躺地上被压扁后笔画发虚：`bold` 加 0.02–0.035。
- 用了字体一定 `await document.fonts.load(...)` 再画字；`catch` 掉，没字体就退到系统字体，片子照样能跑。
- 思源宋体是可变字体，默认最细（ExtraLight），靠 `bold` 撑起来。
- `index.html` 的背景色要写成片子的底色（`new_film.py --bg`），不然加载那一下闪黑。
- Courier New（`C:\Windows\Fonts\cour.ttf`）只能本机用，公开版换 OFL 等宽体。
