#!/usr/bin/env python3
"""生成扩展图标（纯标准库，无需 Pillow）。

设计：蓝色渐变圆角方块 + 白色 X + 白色下载箭头。
用 SDF（有向距离场）在 4x 超采样下光栅化，再盒式降采样得到平滑边缘。
输出：src/assets/icon{16,32,48,128}.png
"""
import math
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "src", "assets")
SIZES = (16, 32, 48, 128)
SS = 4  # 超采样倍数

C0 = (0x4e, 0xc8, 0xff)  # 渐变起点（浅蓝）
C1 = (0x0b, 0x6f, 0xcf)  # 渐变终点（深蓝）
WHITE = (255.0, 255.0, 255.0)


def clamp(v, lo=0.0, hi=1.0):
    return lo if v < lo else hi if v > hi else v


def sd_round_box(px, py, cx, cy, hx, hy, r):
    qx = abs(px - cx) - hx + r
    qy = abs(py - cy) - hy + r
    return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - r


def sd_segment(px, py, ax, ay, bx, by):
    pax, pay = px - ax, py - ay
    bax, bay = bx - ax, by - ay
    denom = bax * bax + bay * bay
    h = clamp((pax * bax + pay * bay) / denom) if denom else 0.0
    return math.hypot(pax - bax * h, pay - bay * h)


# 白色图形（归一化坐标 0..1）：X 的两笔 + 下载箭头（竖杆 + 箭头两翼）
STROKES = [
    (0.255, 0.165, 0.745, 0.475, 0.057),
    (0.745, 0.165, 0.255, 0.475, 0.057),
    (0.500, 0.545, 0.500, 0.775, 0.048),
    (0.500, 0.830, 0.345, 0.675, 0.048),
    (0.500, 0.830, 0.655, 0.675, 0.048),
]


def sample(x, y):
    """返回 (r, g, b, a)，分量 0..255（浮点）。"""
    if sd_round_box(x, y, 0.5, 0.5, 0.5, 0.5, 0.235) > 0:
        return (0.0, 0.0, 0.0, 0.0)
    # 背景渐变（左上 → 右下）
    t = clamp((x * 0.45 + y * 0.65 - 0.05) / 0.9)
    r = C0[0] + (C1[0] - C0[0]) * t
    g = C0[1] + (C1[1] - C0[1]) * t
    b = C0[2] + (C1[2] - C0[2]) * t
    # 左上角柔和高光
    sheen = max(0.0, 1.0 - math.hypot(x - 0.18, y - 0.05) / 0.75) * 0.10
    if sheen > 0:
        r += (255 - r) * sheen
        g += (255 - g) * sheen
        b += (255 - b) * sheen
    for ax, ay, bx, by, rad in STROKES:
        if sd_segment(x, y, ax, ay, bx, by) <= rad:
            return (WHITE[0], WHITE[1], WHITE[2], 255.0)
    return (r, g, b, 255.0)


def render(size):
    """渲染单个尺寸，返回 RGBA 字节串（已做超采样降采样）。"""
    big = size * SS
    rows = []
    for py in range(big):
        y = (py + 0.5) / big
        row = []
        for px in range(big):
            x = (px + 0.5) / big
            row.append(sample(x, y))
        rows.append(row)

    out = bytearray()
    inv = 1.0 / (SS * SS)
    for oy in range(size):
        out.append(0)  # PNG 行过滤类型 0
        for ox in range(size):
            sr = sg = sb = sa = 0.0
            for dy in range(SS):
                row = rows[oy * SS + dy]
                for dx in range(SS):
                    r, g, b, a = row[ox * SS + dx]
                    sr += r * a
                    sg += g * a
                    sb += b * a
                    sa += a
            alpha = sa * inv
            if sa > 0:
                out.extend(
                    (
                        int(round(clamp(sr / sa, 0, 255))),
                        int(round(clamp(sg / sa, 0, 255))),
                        int(round(clamp(sb / sa, 0, 255))),
                        int(round(clamp(alpha, 0, 255))),
                    )
                )
            else:
                out.extend((0, 0, 0, 0))
    return bytes(out)


def write_png(path, size, raw):
    def chunk(tag, data):
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    with open(path, "wb") as fh:
        fh.write(data)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for size in SIZES:
        raw = render(size)
        path = os.path.join(OUT_DIR, f"icon{size}.png")
        write_png(path, size, raw)
        print(f"{path}  {os.path.getsize(path)} bytes")


if __name__ == "__main__":
    main()
