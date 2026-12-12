"""Build the final BIOTENSOR AI FORGE logo SVGs (BT-01.02.04 / BT-01.02.05).

The mark is the calibrated B described in the Master Blueprint (scale ticks, slanted
lower frame, Mint reference point), redrawn as clean geometry from the approved
lockup (logo/legacy/biotensor-ai-forge-lockup.png). The wordmark is converted to
outlines from IBM Plex Sans Thai (SIL OFL 1.1) so it renders the same everywhere.

Run from the workspace root:

    python 07-SHARED/brand-assets/tools/build_logo_svgs.py [path-to-font-dir]

The default font directory is the copy installed by the website
(01-WEBSITE/node_modules/@fontsource/ibm-plex-sans-thai/files).
"""
import sys
from pathlib import Path

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[3]
FONT_DIR = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "01-WEBSITE/node_modules/@fontsource/ibm-plex-sans-thai/files"
OUT = ROOT / "07-SHARED/brand-assets/logo"

INK, MINT, SOFT, WHITE = "#070E19", "#39E6B0", "#F4F7F6", "#FFFFFF"
VARIANTS = {  # name: (mark + wordmark colour, reference point colour)
    "light": (INK, MINT),
    "dark": (SOFT, MINT),
    "mono-black": (INK, INK),
    "mono-white": (WHITE, WHITE),
}

# Mark geometry in mark units (stroke = 10). Bounding box: 0..83 x 0..116.
MARK_W, MARK_H = 83, 116
STEM = "M8 0h10v116H8z"
TICKS = "".join(f"M0 {y:g}h8v3H0z" for y in (11.5, 34, 56.5, 79, 101.5))
# Frame with two counters (even-odd): outer outline, upper counter, slanted lower counter.
FRAME = "M18 12H64V59.4L80 106H18z M21 22V54H54V22z M21 64V96H66L55 64z"
DOT = (76, 101, 7)


def mark(fg, dot, transform="", ticks=True):
    t = f' transform="{transform}"' if transform else ""
    tick = f'<path fill="{fg}" d="{TICKS}"/>' if ticks else ""
    return (f'<g{t}>{tick}<path fill="{fg}" d="{STEM}"/><path fill="{fg}" fill-rule="evenodd" d="{FRAME}"/>'
            f'<circle cx="{DOT[0]}" cy="{DOT[1]}" r="{DOT[2]}" fill="{dot}"/></g>')


def text_path(font_file, text, cap_height, tracking, x, baseline):
    """Outline text so its cap height equals cap_height; tracking is in output units. Returns (path data, width)."""
    font = TTFont(font_file)
    cmap, glyphs, hmtx = font.getBestCmap(), font.getGlyphSet(), font["hmtx"]
    scale = cap_height / font["OS/2"].sCapHeight
    pen, cursor = SVGPathPen(glyphs), x
    for i, ch in enumerate(text):
        name = cmap[ord(ch)]
        if i == 0:  # optically align the first stem to x
            bp = BoundsPen(glyphs)
            glyphs[name].draw(bp)
            cursor -= (bp.bounds[0] if bp.bounds else 0) * scale
        glyphs[name].draw(TransformPen(pen, (scale, 0, 0, -scale, cursor, baseline)))
        cursor += hmtx[name][0] * scale + tracking
    return pen.getCommands(), cursor - tracking - x


def svg(w, h, title, body):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w:g}" height="{h:g}" viewBox="0 0 {w:g} {h:g}" '
            f'role="img" aria-label="{title}">\n<title>{title}</title>\n{body}\n</svg>\n')


def write(name, content):
    (OUT / name).write_text(content, encoding="utf-8", newline="\n")
    return name


def main():
    bold = FONT_DIR / "ibm-plex-sans-thai-latin-700-normal.woff"
    semi = FONT_DIR / "ibm-plex-sans-thai-latin-600-normal.woff"
    pad, text_x = 8, 8 + MARK_W + 14
    word, word_w = text_path(bold, "BIOTENSOR", 35, 1, text_x, pad + 56)
    # "AI FORGE" is tracked out to about three quarters of the main word, as in the lockup.
    sub_w0 = text_path(semi, "AI FORGE", 19, 0, text_x, 0)[1]
    sub_track = (0.76 * word_w - sub_w0) / 7  # spread over the 7 gaps
    sub, sub_w = text_path(semi, "AI FORGE", 19, sub_track, text_x, pad + 88)
    width, height = round(text_x + max(word_w, sub_w) + pad), MARK_H + 2 * pad
    OUT.mkdir(parents=True, exist_ok=True)
    written = []
    for name, (fg, dot) in VARIANTS.items():
        body = mark(fg, dot, f"translate({pad} {pad})") + f'\n<path fill="{fg}" d="{word}"/>\n<path fill="{fg}" d="{sub}"/>'
        written.append(write(f"biotensor-logo-horizontal-{name}.svg", svg(width, height, "BIOTENSOR AI FORGE", body)))
        written.append(write(f"biotensor-mark-{name}.svg", svg(MARK_W, MARK_H, "BIOTENSOR mark", mark(fg, dot))))
    # App icon: Soft White mark on a Deep Ink rounded square (128 grid).
    s = 88 / MARK_H
    tile = f'<rect width="128" height="128" rx="26" fill="{INK}"/>\n'
    written.append(write("biotensor-app-icon.svg", svg(128, 128, "BIOTENSOR AI FORGE app icon", tile + mark(
        SOFT, MINT, f"translate({(128 - MARK_W * s) / 2:.2f} {(128 - MARK_H * s) / 2:.2f}) scale({s:.4f})"))))
    # Small sizes (16-32 px): no ticks, frame enlarged so strokes stay at least 1.5 px.
    s = 104 / 94  # frame height 12..106 fills ~81% of the tile
    written.append(write("biotensor-app-icon-small.svg", svg(128, 128, "BIOTENSOR AI FORGE app icon", tile + mark(
        SOFT, MINT, f"translate({64 - 49 * s:.2f} {64 - 59 * s:.2f}) scale({s:.4f})", ticks=False))))
    print(f"wrote {len(written)} SVGs to {OUT} (horizontal {width}x{height})")


if __name__ == "__main__":
    main()
