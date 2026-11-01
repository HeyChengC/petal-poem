# petal-poem 古诗短片

一句诗，把里面的动词按字面演出来。千树万树梨花开，就真的一棵接一棵开到天边。动作由成千上万朵小花来完成，镜头不动，诗躺在地上，等着被花碰到。

![《千树万树梨花开》](docs/demo.gif)

这是用这个 skill 做的第一条原创片《千树万树梨花开》，11 秒，3:4 竖屏，这里压成了没有声音的 GIF。

朱红底，一排光秃秃的梨树斜着退向天边。第 1 秒最近那棵忽然开满，然后一棵接一棵往远处开。后半段一阵回风把花吹下来，落到地上那行字上。

花、树、风、字都是 three.js 加一个小物理模拟算出来的。声音也是按画面里的事件自动合成的：风声、开花那一下"噗"、八音盒配乐。

## 这个风格难在哪

让 AI 直接做"一句诗配花"，它会做成这样：深色渐变底，发光的月亮或者萤火，插画一样的物件，一行大字幕压在画面上。拿两道题让没看过这个 skill 的 AI 试过，两条都是这样，其中一条全片只有 7 朵花。

这个风格反过来：

> 把这句诗的动词按字面演成一次物理事件，由成千上万个小东西来完成；不是给一句诗配一段一直在飘的粒子特效，再压一个大标题。

后面的规矩都从这句话来：

- 世界几乎是空的。第一帧只有一个物件（一扇门、一枝花、一排树）和大片纯色。
- 事件在前 1.3 秒就发生，钩子就是事件本身。
- 诗句用小字躺在世界的一个表面上（地上、水面上），事件会碰到它。
- 镜头不动，动的全是世界。
- 后半段只转一次：进来一种新的物理，比如一阵风、一朵花落水。
- 最后停在痕迹上，声音淡出，不做循环。

## 怎么用

```bash
git clone https://github.com/HeyChengC/petal-poem.git ~/.claude/skills/petal-poem
cd ~/.claude/skills/petal-poem/scripts
npm i playwright
npx playwright install chromium
pip install numpy scipy soundfile opencv-python pillow
```

ffmpeg 也要装，放进 PATH。

装完重启 Claude Code，跟它说"把这句诗演出来：人闲桂花落"。

它会先拆诗：很多个小东西是什么，动词怎么按字面发生，从诗里找一个物件当焦点。再把同一帧换几种底色并排给你挑，然后出静帧、整片，按事件合成声音，最后量一遍和参考片差多少。底色、字体、选哪句诗，这几样它会停下来问你。

字体不随仓库给：诗句用思源宋体，署名用一个等宽字体，自己下好，建片子的时候用 `--font` 指过去。想自己跑梨花这条例子：先 `python scripts/new_film.py films/lihua --engine` 建一个带引擎的片子目录，再把 `examples/lihua/` 里的 `film.js`、`index.html`、`sound.json`、`timeline.json` 拷进去，然后 `node scripts/render.mjs --dir films/lihua --video`。没有字体也能跑，只是字会变成系统字体。

## 里面有什么

`SKILL.md` 是 AI 读的入口：不变的骨架、屏上的字怎么放、一条片的流程、绝不做的事。

| 文件 | 干什么 |
|---|---|
| `references/style-card.md` | 风格卡，15 节，结论都带从参考片量出来的数 |
| `references/taste.md` | 踩过的坑，做对和差一点的对照 |
| `references/engine.md` | 引擎怎么用 |
| `references/production.md` | 命令、每一轮怎么迭代、交片前自查 |
| `scripts/petal.js` | 引擎：上万朵花一次画完、弹簧、物理、地上的字、事件 |
| `scripts/new_film.py` | 新建一条片：画布、引擎、字体、底色 |
| `scripts/render.mjs` | 逐帧渲染：静帧、连续帧、整片，还能导出事件表 |
| `scripts/sound.py` | 按事件表合成声音，统一响度，封进成片 |
| `scripts/petal_metrics.py` | 量片子：第一帧空不空、主事件几秒发生、结尾静不静、字多大 |
| `scripts/tile.py` | 把几张静帧拼成一张，比底色用 |
| `examples/lihua/` | 梨花这条的导演表、源文件、底色和字体的比较图 |
| `anchors/` | 没看 skill 的 AI 做出来的样子，当反面对照 |

## 现在的状态

- 风格是从两条参考片学来的。梨花是用它做的第一条原创，你看过，底色、字体、声音都定了。
- 梨花还有两处偏差：第一帧比参考片满（4.8%，参考片不到 1%），结尾两秒还有花在落。
- 还没让没看过参考片的 AI 只拿这份 skill 独立做一条。第二条原创《人闲桂花落》也还没做。
- `Water`、`branchTexture`、光晕这几块代码还没实际测过。
