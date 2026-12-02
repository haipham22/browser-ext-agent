#!/usr/bin/env python3
"""Regenerate extension icons: 16/48/128 PNG from the PIL drawing below.

Design: dark rounded square, white browser window, green agent cursor —
matches the popup's enabled-green (#1a7f37 family). Draw at 1024 (8x of 128),
downscale with LANCZOS for clean anti-aliasing at every size.

Usage: mise exec -- python3 scripts/make-extension-icons.py
"""
import os

from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(__file__), '..', 'packages', 'extension', 'public', 'icons')
S = 1024  # supersample canvas

BG = (15, 23, 42)        # slate-900 #0f172a
WINDOW = (248, 250, 252) # slate-50
BAR = (226, 232, 240)    # slate-200
DOT = (100, 116, 139)    # slate-500
GREEN = (22, 163, 74)    # green-600 #16a34a
GREEN_DARK = (21, 128, 61) # green-700

img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# rounded-square background
d.rounded_rectangle([0, 0, S, S], radius=int(S * 0.21), fill=BG)

# browser window (white panel) with slate top bar
wx0, wy0, wx1, wy1 = 128, 192, 896, 896
d.rounded_rectangle([wx0, wy0, wx1, wy1], radius=64, fill=WINDOW)
d.rectangle([wx0, wy0 + 64, wx1, wy0 + 176], fill=BAR)
# re-round the bar's top corners by redrawing the panel outline over it
d.rounded_rectangle([wx0, wy0, wx1, wy1], radius=64, outline=WINDOW, width=8)

# traffic dots in the bar
for i, cx in enumerate((224, 352, 480)):
    d.ellipse([cx - 40, 312 - 40, cx + 40, 328 + 40], fill=DOT)

# url pill in the bar
d.rounded_rectangle([544, 272, 800, 368], radius=48, fill=WINDOW)

# content lines on the page body
for y in (512, 648, 784):
    d.rounded_rectangle([192, y, 736, y + 72], fill=(203, 213, 225), radius=36)  # slate-300

# green agent cursor, overlapping the window's right edge
# classic pointer silhouette (FA arrow-pointer proportions), dark outline
# so it reads on both the white window and the dark background
pts = [
    (700, 520),   # tip
    (700, 796),   # left edge bottom
    (772, 726),   # notch left
    (818, 840),   # tail bottom-left
    (883, 812),   # tail bottom-right
    (842, 709),   # notch right
    (964, 709),   # right edge
]
d.polygon(pts, fill=GREEN, outline=BG, width=18)

for size in (128, 48, 16):
    im = img.resize((size, size), Image.LANCZOS)
    os.makedirs(PNG_OUT_DIR := OUT, exist_ok=True)
    im.save(os.path.join(PNG_OUT_DIR, f'icon-{size}.png'))

print('icons written to', OUT)
