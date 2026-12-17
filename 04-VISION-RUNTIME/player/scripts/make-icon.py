"""Draw the Vision Runtime app icon (brand app icon geometry, 07-SHARED/brand-assets/logo/biotensor-app-icon.svg)
on a pale purple background (07-SHARED/brand-assets/logo/biotensor-vision-runtime-app-icon{,-small}.svg) with the light-background mark colours (Deep Ink mark + Mint dot).

usage: python scripts/make-icon.py <out dir> [bg hex]
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(sys.argv[1])
BG = sys.argv[2] if len(sys.argv) > 2 else "#E6DFF7"
INK, MINT = "#070E19", "#39E6B0"


def draw(size: int, small: bool = False) -> Image.Image:
    ss = 4
    S = size * ss
    k = S / 128.0
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, S - 1, S - 1], radius=26 * k, fill=BG)
    # 16-32 px: the brand small icon (no scale ticks, larger frame) keeps lines at least 1.5 px
    tx, ty, sc = (9.79, -1.28, 1.1064) if small else (32.52, 20.00, 0.7586)

    def P(x, y):
        return ((tx + x * sc) * k, (ty + y * sc) * k)

    def rect(x, y, w, h):
        d.polygon([P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h)], fill=INK)

    if not small:
        for y in (11.5, 34, 56.5, 79, 101.5):
            rect(0, y, 8, 3)
    rect(8, 0, 10, 116)
    # even-odd shape: outer minus two windows
    d.polygon([P(18, 12), P(64, 12), P(64, 59.4), P(80, 106), P(18, 106)], fill=INK)
    d.polygon([P(21, 22), P(54, 22), P(54, 54), P(21, 54)], fill=BG)
    d.polygon([P(21, 64), P(55, 64), P(66, 96), P(21, 96)], fill=BG)
    cx, cy = P(76, 101)
    r = 7 * sc * k
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=MINT)
    return img.resize((size, size), Image.LANCZOS)


OUT.mkdir(parents=True, exist_ok=True)
draw(256).save(OUT / "biotensor-app-icon-256.png")
big = draw(1024)
big.save(OUT / "preview-1024.png")
frames = [draw(n, small=n <= 32) for n in (16, 20, 24, 32, 40, 48, 64, 128, 256)]
frames[-1].save(OUT / "biotensor-app-icon.ico", format="ICO", sizes=[f.size for f in frames], append_images=frames[:-1])
print("ok", BG)
