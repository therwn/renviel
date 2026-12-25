#!/usr/bin/env python3
"""Windows installer (NSIS MUI2) artwork in Renviel's look.

Writes src-tauri/icons/nsis-sidebar.bmp (164x314, welcome/finish pages) and
nsis-header.bmp (150x57, the other pages' header strip) — 24-bit BMPs as
NSIS wants them. The mark is the app's dot matrix (DotMatrixLoader GRID_LG,
sampled from the real icon) tinted with the Welcome card's holographic
palette (styles.css .holo-stroke). No text: the pages print their own titles,
and no font licensing questions.

    python3 src-tauri/scripts/nsis-art.py      (needs Pillow)
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

GRID = [
    "000000110011000000",
    "000011110011110000",
    "000111110011111000",
    "011111110011111110",
    "111111110011111111",
    "111111110011111111",
    "111111110011111111",
    "111111100001111111",
    "111110000000011111",
    "111110000000011111",
    "111111100001111111",
    "111111110011111111",
    "111111110011111111",
    "111111110011111111",
    "011111110011111110",
    "000111110011111000",
    "000011110011110000",
    "000000110011000000",
]
BG = (17, 17, 18)  # dark theme --background
FG = (244, 246, 255)  # dark theme --foreground
HOLO = [(125, 211, 252), (196, 181, 253), (240, 171, 252), (134, 239, 172)]
SCALE = 4  # draw big, downsample for smooth dots

OUT = Path(__file__).resolve().parent.parent / "icons"


def mix(a, b, t):
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def holo(t):
    """position 0..1 along the holographic palette"""
    t = min(max(t, 0.0), 1.0) * (len(HOLO) - 1)
    i = min(int(t), len(HOLO) - 2)
    return mix(HOLO[i], HOLO[i + 1], t - i)


def draw_mark(d, cx, cy, pitch, radius, color_at):
    n = len(GRID)
    x0 = cx - (n - 1) * pitch / 2
    y0 = cy - (n - 1) * pitch / 2
    for y, row in enumerate(GRID):
        for x, cell in enumerate(row):
            if cell == "1":
                px, py = x0 + x * pitch, y0 + y * pitch
                d.ellipse((px - radius, py - radius, px + radius, py + radius), fill=color_at(x / (n - 1), y / (n - 1)))


def sidebar():
    w, h = 164 * SCALE, 314 * SCALE
    img = Image.new("RGB", (w, h), BG)
    # faint background dot grid (the website's grid, dimmed)
    d = ImageDraw.Draw(img)
    step, r = 12 * SCALE, 0.7 * SCALE
    for gy in range(step // 2, h, step):
        for gx in range(step // 2, w, step):
            d.ellipse((gx - r, gy - r, gx + r, gy + r), fill=mix(BG, FG, 0.07))
    # soft glow behind the mark
    cx, cy = w // 2, int(h * 0.36)
    glow = Image.new("RGB", (w, h), BG)
    gd = ImageDraw.Draw(glow)
    gr = 70 * SCALE
    gd.ellipse((cx - gr, cy - gr, cx + gr, cy + gr), fill=mix(BG, HOLO[1], 0.16))
    glow = glow.filter(ImageFilter.GaussianBlur(30 * SCALE))
    img = Image.blend(img, glow, 0.85)
    # the dot-matrix mark: light dots with a diagonal holographic sheen
    d = ImageDraw.Draw(img)
    draw_mark(d, cx, cy, 5.2 * SCALE, 1.9 * SCALE, lambda x, y: mix(FG, holo((x + y) / 2), 0.45))
    # a hairline of the holographic edge along the bottom
    for x in range(w):
        c = mix(BG, holo(x / w), 0.55)
        d.line((x, h - 2 * SCALE, x, h - 1), fill=c)
    return img.resize((164, 314), Image.LANCZOS)


def header():
    # MUI2's header strip is the light window color; at 57px the dot matrix
    # turns to mush, so the app icon itself sits at the right
    img = Image.new("RGB", (150, 57), (255, 255, 255))
    icon = Image.open(OUT / "icon.png").convert("RGBA").resize((42, 42), Image.LANCZOS)
    img.paste(icon, (150 - 42 - 10, (57 - 42) // 2), icon)
    return img


if __name__ == "__main__":
    sidebar().save(OUT / "nsis-sidebar.bmp")
    header().save(OUT / "nsis-header.bmp")
    print("wrote", OUT / "nsis-sidebar.bmp", OUT / "nsis-header.bmp")
