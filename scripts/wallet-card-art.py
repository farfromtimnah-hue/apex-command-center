#!/usr/bin/env python3
# Builds data/wallet-card-art-v1.json, the SHARED art of the affiliate Apple
# Wallet card (approved design, 2026-12-07). Run only when the design changes;
# nothing is ever made per affiliate. The only thing on the card face that
# differs per person is the name (Wallet draws the QR itself; the poster view
# shows no text fields), so this stores the face WITHOUT a name plus the
# approved font's letters, and the Worker draws the name when the pass is made.
#
#   python3 scripts/wallet-card-art.py [site img dir]
#
# Face PNG data is split so the Worker never recompresses it: rows above and
# below the name are ready made deflate segments, the name rows are filled in
# and written as stored blocks. Needs Pillow and macOS (Avenir Next).
import base64
import io
import json
import os
import sys
import zlib
from PIL import Image, ImageDraw, ImageEnhance, ImageFont

S = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/apex-website/site/img/")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
W, H = 1125, 1740
K, G = (10, 10, 12), (212, 175, 55)
NAME_MID, NAME_SIZE, BAND0, BAND1 = 565, 92, 471, 636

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
d.line([(W / 2 - 70, 640), (W / 2 + 70, 640)], fill=G, width=4)
g = f(36, 0)
t = "SCAN TO JOIN"
tw = sum(d.textlength(ch, font=g) for ch in t) + 6 * (len(t) - 1) + 96
d.rounded_rectangle([(W - tw) / 2, 688, (W + tw) / 2, 772], 42, fill=G)
spaced(730, t, g, K, 6)
spaced(1440, "apex.resonateai.online", f(40, 7), (190, 190, 195), 2)


def b64(data):
    return base64.b64encode(data).decode()


def sub_rows(im, y0, y1):
    raw = im.tobytes()
    stride = im.width * 3
    out = bytearray()
    for y in range(y0, y1):
        row = raw[y * stride:(y + 1) * stride]
        out.append(1)
        out += row[:3]
        out += bytes((row[i] - row[i - 3]) & 255 for i in range(3, stride))
    return bytes(out)


def deflate(data, mode):
    co = zlib.compressobj(9, zlib.DEFLATED, -15)
    return co.compress(data) + co.flush(mode)


faces = []
for suffix, k in (("", 1), ("@2x", 2), ("@3x", 3)):
    im = c.resize((W * k // 3, H * k // 3), Image.LANCZOS)
    y0, y1 = BAND0 * k // 3, BAND1 * k // 3
    pre, post = sub_rows(im, 0, y0), sub_rows(im, y1, im.height)
    faces.append({
        "suffix": suffix, "scale": k, "width": im.width, "height": im.height, "y0": y0, "y1": y1,
        "pre": b64(deflate(pre, zlib.Z_FULL_FLUSH)), "preAdler": zlib.adler32(pre),
        "band": b64(zlib.compress(im.crop((0, y0, im.width, y1)).tobytes(), 9)),
        "post": b64(deflate(post, zlib.Z_FINISH)), "postAdler": zlib.adler32(post), "postLength": len(post),
    })

# The letters of the approved name font, at the approved size.
font = f(NAME_SIZE, 2)
missing = bytes(font.getmask("\uffff"))
chars = [chr(n) for n in list(range(32, 127)) + list(range(161, 384))] + list("\u2018\u2019\u201c\u201d\u2013\u2014")
glyphs, blob = {}, bytearray()
for ch in chars:
    if ch != " " and (ch == "\u00ad" or bytes(font.getmask(ch)) == missing):
        continue
    canvas = Image.new("L", (300, 300), 0)
    ImageDraw.Draw(canvas).text((100, 150), ch, font=font, fill=255, anchor="lm")
    box = canvas.getbbox() or (100, 150, 100, 150)
    glyphs[ch] = [round(font.getlength(ch), 3), box[0] - 100, box[1] - 150, box[2] - box[0], box[3] - box[1], len(blob)]
    blob += canvas.crop(box).tobytes() if box[2] > box[0] else b""
    assert BAND0 <= NAME_MID + box[1] - 150 and NAME_MID + box[3] - 150 <= BAND1, "letter leaves the name rows: " + ch

icon = Image.open(os.path.join(ROOT, "icons", "apple-touch-icon.png")).convert("RGBA")
icons = {}
for suffix, px in (("", 29), ("@2x", 58), ("@3x", 87)):
    buf = io.BytesIO()
    icon.resize((px, px), Image.LANCZOS).save(buf, "PNG")
    icons["icon" + suffix + ".png"] = b64(buf.getvalue())

out = os.path.join(ROOT, "data", "wallet-card-art-v1.json")
with open(out, "w") as fh:
    json.dump({"nameMid": NAME_MID, "nameSize": NAME_SIZE, "faces": faces, "glyphs": glyphs,
               "glyphPixels": b64(zlib.compress(bytes(blob), 9)), "icons": icons}, fh, separators=(",", ":"))
    fh.write("\n")
print("wrote", out, os.path.getsize(out), "bytes")
