"""生成扩展图标：粉色圆角方块 + 白色对勾，纯 Python 实现，无第三方依赖。

用法：python tools/make_icons.py
输出：仓库根目录下的 icon16.png / icon48.png / icon128.png
"""
import math
import os
import struct
import zlib

OUT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PINK = (251, 114, 153)
WHITE = (255, 255, 255)
SCALE = 4  # 超采样抗锯齿


def rounded_rect_mask(x, y, size, radius, ss):
    """返回 (cx,cy) 是否在圆角矩形内（超采样坐标）。"""
    w = size * ss
    r = radius * ss
    cx, cy = x + ss / 2, y + ss / 2
    corners = [
        (r, r), (w - r, r), (r, w - r), (w - r, w - r),
    ]
    if r < cx < w - r or r < cy < w - r:
        return 0 <= cx <= w and 0 <= cy <= w
    for ox, oy in corners:
        if (cx < r and oy == r) or (cx > w - r and oy == r) or \
           (cx < r and oy == w - r) or (cx > w - r and oy == w - r):
            if (cx - ox) ** 2 + (cy - oy) ** 2 <= r * r:
                return True
    return False


def check_mask(x, y, size, ss):
    """对勾笔画判定，坐标以超采样像素给出。"""
    s = size * ss
    cx, cy = x + ss / 2, y + ss / 2
    p1 = (0.24 * s, 0.52 * s)
    p2 = (0.44 * s, 0.72 * s)
    p3 = (0.78 * s, 0.30 * s)
    thick = max(1.2, 0.085 * s)

    def dist_to_seg(px, py, a, b):
        dx, dy = b[0] - a[0], b[1] - a[1]
        l2 = dx * dx + dy * dy
        if l2 == 0:
            return math.hypot(px - a[0], py - a[1])
        t = max(0, min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2))
        return math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy))

    d = min(dist_to_seg(cx, cy, p1, p2), dist_to_seg(cx, cy, p2, p3))
    return d <= thick / 2


def make_png(size):
    ss = SCALE
    radius = size * 0.22
    rows = []
    for py in range(size):
        row = bytearray()
        for px in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(ss):
                for sx in range(ss):
                    x, y = px * ss + sx, py * ss + sy
                    if not rounded_rect_mask(x, y, size, radius, ss):
                        continue
                    color = WHITE if check_mask(x, y, size, ss) else PINK
                    acc[0] += color[0]
                    acc[1] += color[1]
                    acc[2] += color[2]
                    acc[3] += 255
            total = ss * ss
            row.extend([acc[0] // total, acc[1] // total, acc[2] // total, acc[3] // total])
        rows.append(bytes(row))

    raw = b"".join(b"\x00" + r for r in rows)

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    path = os.path.join(OUT, f"icon{size}.png")
    with open(path, "wb") as f:
        f.write(png)
    print(path, len(png), "bytes")


if __name__ == "__main__":
    for s in (16, 48, 128):
        make_png(s)
