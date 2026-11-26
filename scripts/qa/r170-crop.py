"""
把同一帧画布里采样到的节点裁出来放大，做「已学 vs 未学」并排对照。
用法：python r170-crop.py <points.json> <out.png>
points.json 来自 r170：画布帧与坐标是同一个 evaluate 导出的，所以只需按 dpr 缩放，不需要任何偏移。
"""
import json
import sys
from PIL import Image, ImageDraw, ImageFont

pts_path = sys.argv[1] if len(sys.argv) > 1 else 'data/qa/r170-points.json'
out_path = sys.argv[2] if len(sys.argv) > 2 else 'data/qa/r170-2-compare.png'

SCALE = 8
HALF = 20          # 每格裁 40x40（CSS 像素）
GAP = 12
LABEL_H = 20

with open(pts_path, encoding='utf-8') as f:
    d = json.load(f)

img = Image.open(d['shot']).convert('RGB')
dpr = d.get('dpr') or 1

lit = [s for s in d['samples'] if s['lit']][:4]
un = [s for s in d['samples'] if not s['lit']][:4]
cols = lit + un
n = len(cols)
if n == 0:
    raise SystemExit('没有样本')
cell = int(HALF * 2 * SCALE)
W = n * cell + (n + 1) * GAP
H = cell + LABEL_H + GAP * 2

out = Image.new('RGB', (W, H), (247, 248, 250))
dr = ImageDraw.Draw(out)
try:
    font = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 15)
except Exception:
    font = ImageFont.load_default()

for i, s in enumerate(cols):
    x, y = s['x'] * dpr, s['y'] * dpr
    half = HALF * dpr
    part = img.crop((int(x - half), int(y - half), int(x + half), int(y + half)))
    part = part.resize((cell, cell), Image.NEAREST)
    px = GAP + i * (cell + GAP)
    out.paste(part, (px, GAP))
    tag = '已学' if s['lit'] else '未学'
    color = (22, 88, 200) if s['lit'] else (140, 148, 160)
    dr.text((px + 2, GAP + cell + 3), f'{tag} · {s["name"]}'[:18], fill=color, font=font)

out.save(out_path)
print('wrote', out_path, out.size)