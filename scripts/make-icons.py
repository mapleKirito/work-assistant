#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
图标素材生成：从一张原图产出「应用图标」与「托盘图标」。

输出（assets/）：
  icon.ico      16/20/24/32/40/48/64/128/256 多尺寸，给打包后的 exe 与安装包用
  icon.png      256x256，运行时窗口图标（BrowserWindow icon）
  icon-512.png  512x512，Linux 打包图标
  icon.icns     macOS 打包图标
  tray.png      16x16，Windows 托盘 1x
  tray@2x.png   32x32，HiDPI（Electron 按 @2x 命名自动配对）

为什么要分开做：
  托盘图标在任务栏里只有 16px，整张立绘缩进去会糊成一团，
  所以托盘用「头部特写 + 圆形遮罩」，应用图标用完整方形立绘。

依赖 Pillow（仅作图时需要，不进运行时）：
  pip install pillow
用法：
  python scripts/make-icons.py build     # 生成到 assets/
  python scripts/make-icons.py preview   # 生成候选对比图到 .workbuddy/tmp/
"""

import os
import sys

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = r"C:\Users\maple\Pictures\1826444715204194307.jpg"
ASSETS = os.path.join(ROOT, "assets")
TMP = os.path.join(ROOT, ".workbuddy", "tmp")

# 原图 300x300。托盘取「上半身」——实测整图缩到 16px 会糊成一团，
# 头部特写又只剩刘海和眼睛看不出人形，上半身（头发轮廓+脸+肩）辨识度最好
TRAY_CROP = (36, 0, 264, 228)    # 正方形裁切框 228x228
TRAY_SS = 4                      # 遮罩超采样倍数，保证边缘平滑
TRAY_ROUND = 0.20                # 圆角方形，与贴纸风格一致

ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]


def round_mask(size, ratio, ss=TRAY_SS):
    """圆角/圆形遮罩；在高分辨率下绘制再缩小，边缘才不会有锯齿"""
    big = size * ss
    mask = Image.new("L", (big, big), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle(
        [0, 0, big - 1, big - 1], radius=int(big * ratio), fill=255
    )
    return mask.resize((size, size), Image.LANCZOS)


def tray_icon(source, size, crop_box=None, ratio=None):
    """托盘图标：裁切 + 圆形/圆角遮罩"""
    crop = source.crop(crop_box or TRAY_CROP).convert("RGB")
    big = crop.resize((size * TRAY_SS, size * TRAY_SS), Image.LANCZOS)
    big.putalpha(round_mask(size * TRAY_SS, TRAY_ROUND if ratio is None else ratio, 1))
    return big.resize((size, size), Image.LANCZOS)


def app_icon(source, size):
    """应用图标：完整方形立绘，四角轻微圆角（Windows 会自己再套一层外壳）"""
    big = source.convert("RGB").resize((size * 4, size * 4), Image.LANCZOS)
    big.putalpha(round_mask(size * 4, 0.18, 1))
    return big.resize((size, size), Image.LANCZOS)


def build():
    source = Image.open(SRC)
    os.makedirs(ASSETS, exist_ok=True)

    # ---- 应用图标 ----
    master = app_icon(source, 256)
    master.save(os.path.join(ASSETS, "icon.png"), "PNG")
    ico_path = os.path.join(ASSETS, "icon.ico")
    master.save(ico_path, format="ICO", sizes=[(s, s) for s in ICO_SIZES])
    # Linux（AppImage / deb）需要 512 以上，macOS 用 ICNS
    app_icon(source, 512).save(os.path.join(ASSETS, "icon-512.png"), "PNG")
    app_icon(source, 1024).save(os.path.join(ASSETS, "icon.icns"), format="ICNS")

    # ---- 托盘图标 ----
    tray_icon(source, 16).save(os.path.join(ASSETS, "tray.png"), "PNG")
    tray_icon(source, 32).save(os.path.join(ASSETS, "tray@2x.png"), "PNG")

    for name in ("icon.png", "icon.ico", "icon-512.png", "icon.icns", "tray.png", "tray@2x.png"):
        p = os.path.join(ASSETS, name)
        print(f"  {name:12s} {os.path.getsize(p):>7d} bytes")


def preview():
    """把候选方案放大成对比图，肉眼确认 16px 下的辨识度"""
    source = Image.open(SRC)
    os.makedirs(TMP, exist_ok=True)

    variants = [
        ("整图·方形", lambda s: app_icon(source, s)),
        ("上半身·方形", lambda s: tray_icon(source, s, (36, 0, 264, 228), 0.20)),
        ("上半身·圆形", lambda s: tray_icon(source, s, (36, 0, 264, 228), 0.50)),
        ("头部·圆形", lambda s: tray_icon(source, s, (70, 26, 230, 186), 0.50)),
    ]
    sizes = [16, 24, 32, 48]
    scale = 8
    pad = 16
    cell_w = max(sizes) * scale + pad
    cell_h = max(sizes) * scale + pad + 18

    canvas = Image.new(
        "RGB", (cell_w * len(sizes) + pad, cell_h * len(variants) + pad), (40, 44, 52)
    )
    draw = ImageDraw.Draw(canvas)

    for row, (label, fn) in enumerate(variants):
        y0 = pad + row * cell_h
        draw.text((pad, y0), label, fill=(230, 233, 238))
        for col, size in enumerate(sizes):
            img = fn(size)
            x = pad + col * cell_w + (max(sizes) * scale - size * scale) // 2
            y = y0 + 18 + (max(sizes) * scale - size * scale) // 2
            canvas.paste(img.resize((size * scale, size * scale), Image.NEAREST), (x, y), img.resize((size * scale, size * scale), Image.NEAREST))

    out = os.path.join(TMP, "icon-preview.png")
    canvas.save(out, "PNG")
    print(out)


def _round_full(source, size):
    big = source.convert("RGB").resize((size * TRAY_SS, size * TRAY_SS), Image.LANCZOS)
    big.putalpha(round_mask(size * TRAY_SS, 0.5, 1))
    return big.resize((size, size), Image.LANCZOS)


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "build"
    (preview if mode == "preview" else build)()
