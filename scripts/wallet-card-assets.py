#!/usr/bin/env python3
# Makes the pictures for one affiliate's Apple Wallet card (approved design,
# 2026-12-07, knowledge/apex-wallet-pass-affiliate-card-plan-2026-12-06): the
# card face with the person's NAME baked in (Wallet's poster view shows the
# picture, not text fields), at 1x, 2x and 3x, and the shared icon.
#
# The drawing steps are copied from the approved generator
# (~/code-reports/apex-wallet-card/poster2.py). Needs Pillow and the website
# pictures (apex-logo.png, mountain.webp). Writes files only; uploading them to
# R2 is a separate, deliberate step (see the build report):
#
#   python3 scripts/wallet-card-assets.py "Carla Contadora" <partner id> <out dir> [site img dir]
#
# Output in <out dir>:
#   bg/<partner id>.png, bg/<partner id>@2x.png, bg/<partner id>@3x.png
#   icon.png, icon@2x.png, icon@3x.png   (from icons/apple-touch-icon.png)
# R2 keys the Worker reads: wallet/bg/<partner id>[...].png and wallet/icon[...].png
import os
import re
import sys
from PIL import Image, ImageDraw, ImageEnhance, ImageFont

if len(sys.argv) < 4:
    sys.exit('usage: wallet-card-assets.py "<name>" <partner id> <out dir> [site img dir]')
NAME, PID, OUT = sys.argv[1].strip(), sys.argv[2], sys.argv[3]
if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", PID):
    sys.exit("partner id: letters, digits, - and _ only")
S = sys.argv[4] if len(sys.argv) > 4 else os.path.expanduser("~/apex-website/site/img/")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
W, H = 1125, 1740
K, G = (10, 10, 12), (212, 175, 55)

c = Image.new("RGB", (W, H), K)
m = Image.open(os.path.join(S, "mountain.webp")).convert("RGB")
r = max(W / m.width, 760 / m.height)
m = m.resize((round(m.width * r) + 1, round(m.height * r) + 1), Image.LANCZOS)
x = (m.width - W) // 2
m = ImageEnhance.Brightness(m.crop((x, 0, x + W, 760))).enhance(0.62)
mask = Image.new("L", (W, 760), 255)
md = ImageDraw.Draw(mask)
for i in range(300):
    md.line([(0, 759 - i), (W, 759 - i)], fill=int(255 * (i / 300) ** 1.4))
for i in range(220):
    md.line([(0, i), (W, i)], fill=int(255 * (0.15 + 0.85 * i / 220)))
c.paste(m, (0, 0), mask)
d = ImageDraw.Draw(c)


def f(sz, i):
    return ImageFont.truetype("/System/Library/Fonts/Avenir Next.ttc", sz, index=i)


def spaced(y, text, font, fill, sp):
    w = sum(d.textlength(ch, font=font) for ch in text) + sp * (len(text) - 1)
    xx = (W - w) / 2
    for ch in text:
        d.text((xx, y), ch, font=font, fill=fill, anchor="lm")
        xx += d.textlength(ch, font=font) + sp


logo = Image.open(os.path.join(S, "apex-logo.png")).convert("RGBA")
lw = 520
logo = logo.resize((lw, round(lw * logo.height / logo.width)), Image.LANCZOS)
c.paste(logo, ((W - lw) // 2, 185), logo)
spaced(375, "BUSINESS SYSTEMS", f(40, 2), (255, 255, 255), 14)
# The name: the approved size, made smaller only when a long name would not fit.
size = 92
while size > 48 and sum(d.textlength(ch, font=f(size, 2)) for ch in NAME) + len(NAME) > W - 120:
    size -= 4
spaced(565, NAME, f(size, 2), (255, 255, 255), 1)
d.line([(W / 2 - 70, 640), (W / 2 + 70, 640)], fill=G, width=4)
g = f(36, 0)
t = "SCAN TO JOIN"
tw = sum(d.textlength(ch, font=g) for ch in t) + 6 * (len(t) - 1) + 96
d.rounded_rectangle([(W - tw) / 2, 688, (W + tw) / 2, 772], 42, fill=G)
spaced(730, t, g, K, 6)
spaced(1440, "apex.resonateai.online", f(40, 7), (190, 190, 195), 2)

os.makedirs(os.path.join(OUT, "bg"), exist_ok=True)
for suffix, k in (("", 1), ("@2x", 2), ("@3x", 3)):
    c.resize((W * k // 3, H * k // 3), Image.LANCZOS).save(os.path.join(OUT, "bg", PID + suffix + ".png"))
icon = Image.open(os.path.join(ROOT, "icons", "apple-touch-icon.png")).convert("RGBA")
for suffix, px in (("", 29), ("@2x", 58), ("@3x", 87)):
    icon.resize((px, px), Image.LANCZOS).save(os.path.join(OUT, "icon" + suffix + ".png"))
print("wrote", os.path.join(OUT, "bg", PID + "@3x.png"), "and the icons")
