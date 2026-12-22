"""Draws every app icon and start-up picture: python3 tools/make_icons.py   (needs Pillow)"""
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
INK, YELLOW, WHITE = "#1D1B33", "#FFD84D", "#FFFFFF"
LIGHT, DARK = "#F1F2FF", "#17152A"
E = [(6, 6, 5.4, 20), (6, 6, 16, 5.4), (6, 13.3, 19, 5.4), (6, 20.6, 16, 5.4)]   # on a 32 grid
SS = 4   # drawn larger, then scaled down for smooth edges


def letter(d, x, y, size):
    """E with a white sticker edge, centred in a square of this size."""
    k = size / 32
    x += (32 - 31) / 2 * k
    for grow, color in ((2.3, INK), (1.2, WHITE), (0, INK)):
        for ex, ey, w, h in E:
            d.rounded_rectangle([x + (ex - grow) * k, y + (ey - grow) * k, x + (ex + w + grow) * k, y + (ey + h + grow) * k],
                                radius=(1.3 + grow) * k, fill=color)


def icon(size, share):
    im = Image.new("RGB", (size * SS, size * SS), YELLOW)
    s = size * SS * share
    letter(ImageDraw.Draw(im), (size * SS - s) / 2, (size * SS - s) / 2, s)
    return im.resize((size, size), Image.LANCZOS)


def splash(w, h, bg):
    im = Image.new("RGB", (w, h), bg)
    t = round(w * 0.30)
    big = Image.new("RGB", (t * SS, round(t * 1.1) * SS), bg)
    d = ImageDraw.Draw(big)
    n, r, line = t * SS, t * SS * 0.24, round(t * SS * 0.028)
    d.rounded_rectangle([0, n * 0.05, n - 1, n * 1.05], radius=r, fill="#0B0A16" if bg == DARK else INK)
    d.rounded_rectangle([0, 0, n - 1, n - 1], radius=r, fill=YELLOW, outline=INK, width=line)
    letter(d, n * 0.14, n * 0.14, n * 0.72)
    tile = big.resize((t, round(t * 1.1)), Image.LANCZOS)
    im.paste(tile, ((w - t) // 2, round(h * 0.42 - t / 2)))
    return im


for name, size, share in [("apple-touch-icon", 180, .84), ("icon-192", 192, .84), ("icon-512", 512, .84),
                          ("icon-maskable-192", 192, .66), ("icon-maskable-512", 512, .66), ("favicon-32", 32, 1)]:
    icon(size, share).save(ROOT / f"{name}.png", optimize=True)
icon(256, .96).save(ROOT / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])
for p in sorted((ROOT / "splash").glob("*.png")):
    with Image.open(p) as old:
        w, h = old.size
    splash(w, h, DARK if p.stem.endswith("dark") else LIGHT).quantize(64).save(p, optimize=True)
