"""Build Windows .ico files from the exported app-icon PNGs (BT-01.02.05 / BT-01.02.06).

Each size is rendered from the SVG by export_png.mjs (not downscaled here), so small
sizes stay sharp. Run from the workspace root after export_png.mjs:

    python 07-SHARED/brand-assets/tools/build_ico.py
"""
from pathlib import Path

from PIL import Image

PNG = Path(__file__).resolve().parents[1] / "logo/png"
ICO = PNG.parent / "ico"


def build(name, sizes):
    images = [Image.open(PNG / f"biotensor-app-icon-{s}.png").convert("RGBA") for s in sizes]
    largest = images[-1]
    largest.save(ICO / name, format="ICO", sizes=[(s, s) for s in sizes], append_images=images[:-1])
    return name


if __name__ == "__main__":
    ICO.mkdir(exist_ok=True)
    print(build("favicon.ico", [16, 32, 48]))
    print(build("biotensor-app-icon.ico", [16, 20, 24, 32, 40, 48, 64, 128, 256]))
