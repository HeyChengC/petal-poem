# 把几张静帧拼成一张带时间标签的图（省得一张张看）：python tile.py <out.jpg> <tile宽> <列数> img1 img2 ...
import sys, re
from PIL import Image, ImageDraw, ImageFont
out, tw, cols, ims = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4:]
tiles = []
for p in ims:
    im = Image.open(p).convert("RGB"); th = round(im.height * tw / im.width); tiles.append((p, im.resize((tw, th), Image.LANCZOS)))
th = tiles[0][1].height; rows = (len(tiles) + cols - 1) // cols
S = Image.new("RGB", (cols * tw, rows * th), (20, 20, 20)); d = ImageDraw.Draw(S)
try: f = ImageFont.truetype("C:/Windows/Fonts/consolab.ttf", 18)
except Exception: f = ImageFont.load_default()
for i, (p, im) in enumerate(tiles):
    x, y = (i % cols) * tw, (i // cols) * th; S.paste(im, (x, y)); m = re.search(r"([\d.]+)\.(png|jpg)$", p)
    lab = m.group(1) if m else str(i); d.rectangle([x, y, x + 8 + 11 * len(lab), y + 22], fill=(0, 0, 0)); d.text((x + 4, y + 2), lab, font=f, fill=(255, 230, 0))
S.save(out, quality=88); print(out)
