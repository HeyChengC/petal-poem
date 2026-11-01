# petal-poem 古诗短片

一句诗，把里面的动词按字面演出来。千树万树梨花开，就真的一棵接一棵开到天边。动作由成千上万朵小花来完成，镜头不动，诗躺在地上，等着被花碰到。

![《千树万树梨花开》](docs/demo.gif)

这是做的第一条原创片《千树万树梨花开》，11 秒，3:4 竖屏，这里压成了没有声音的 GIF。

朱红底，一排光秃秃的梨树斜着退向天边。第 1 秒最近那棵忽然开满，然后一棵接一棵往远处开。后半段一阵回风把花吹下来，落到地上那行字上。

花、树、风、字都是 three.js 加一个小物理模拟算出来的。声音也是按画面里的事件自动合成的：风声、开花那一下"噗"、八音盒配乐。

## 这个风格难在哪

让 AI 直接做"一句诗配花"，它会做成这样：深色渐变底，发光的月亮或者萤火，插画一样的物件，一行大字幕压在画面上。拿两道题让没看过这个 skill 的 AI 试过，两条都是这样，其中一条全片只有 7 朵花。

这个风格反过来：

> 把这句诗的动词按字面演成一次物理事件，由成千上万个小东西来完成；不是给一句诗配一段一直在飘的粒子特效，再压一个大标题。

后面的规矩都从这句话来：

- 世界几乎是空的。第一帧只有一个物件（一扇门、一枝花、一排树）和大片纯色。
- 事件在前 1.3 秒就发生，钩子就是事件本身。
- 字很小，躺在世界的一个表面上（地上、水面上），事件会碰到它。
- 镜头不动，动的全是世界。
- 后半段只转一次：进来一种新的物理，比如一阵风、一朵花落水。
- 最后停在痕迹上，声音淡出，不做循环。

## 里面有什么

| 文件 | 干什么 |
|---|---|
| `skill/style-card.md` | 风格卡，15 节，结论都带从参考片量出来的数 |
| `skill/scripts/petal.js` | 引擎：舞台、花、字、物理、弹簧、事件 |
| `skill/scripts/new_film.py` | 新建一条片的工程 |
| `skill/scripts/render.mjs` | 逐帧渲染：静帧、连续帧、整片，还能导出事件表 |
| `skill/scripts/sound.py` | 按事件表合成声音，最后统一响度 |
| `skill/scripts/petal_metrics.py` | 量片子：第一帧空不空、主事件几秒发生、结尾静不静、字多大 |
| `films/q4_lihua/` | 《千树万树梨花开》的源文件 |

## 怎么用

这个还没打包成正式 skill，没有 `SKILL.md`，AI 不能一句话直接调用。现在是风格卡、引擎和一条例子，要人带着做。

先把环境装好：

```bash
cd skill/scripts
npm i playwright
npx playwright install chromium
pip install numpy scipy soundfile opencv-python pillow
```

ffmpeg 也要装，放进 PATH。

然后新建一条片，写 `film.js`，一步一步出：

```bash
python skill/scripts/new_film.py films/我的诗 --engine
node skill/scripts/render.mjs --dir films/我的诗 --stills 0.5,1.5,6,10
node skill/scripts/render.mjs --dir films/我的诗 --events
node skill/scripts/render.mjs --dir films/我的诗 --video
python skill/scripts/sound.py films/我的诗 --png
```

字体不随仓库给。梨花这条例子没有字体也能跑，只是字会变成系统字体。想要和成片一样，自己下思源宋体，存成 `films/q4_lihua/fonts/song.ttf`。署名用的等宽字体存成 `films/q4_lihua/fonts/cour.ttf`，开源的等宽字体就行。

## 现在的状态

- 风格是从两条参考片学来的，这条是用它做的第一条原创。
- 梨花这条已经出片，还有两处偏差：第一帧比参考片满（4.8%，参考片不到 1%），结尾两秒还有花在落。
- 第二条原创《人闲桂花落》还没开始。
- `Water`、`branchTexture`、光晕这几块代码还没实际测过。
- 量片子的脚本对中文有两个毛病：认字那一步按英文比对，"字高"的区间是拿英文量的。
- 还没做的：写 `SKILL.md`，让没看过参考片的 AI 只拿 skill 独立做一条。
