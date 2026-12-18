"""Render icons/icon-192.png and icon-512.png (home-screen icons) with the standard library only."""
import math
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "icons"
TOP, BOTTOM = (0x2F, 0x86, 0xE6), (0x17, 0x57, 0xAC)


def segments():
    # snowflake in a 24-unit box centred at 0,0 (same geometry as icon.svg)
    pts = [((0, -12), (0, 12)), ((-10.4, -6), (10.4, 6)), ((-10.4, 6), (10.4, -6))]
    for (a, b) in [((-3, -9.5), (0, -6.6)), ((0, -6.6), (3, -9.5)), ((-3, 9.5), (0, 6.6)), ((0, 6.6), (3, 9.5)),
                   ((-9.7, -1.4), (-5.6, -3.2)), ((-5.6, -3.2), (-6.7, -7.4)), ((9.7, 1.4), (5.6, 3.2)), ((5.6, 3.2), (6.7, 7.4)),
                   ((-9.7, 1.4), (-5.6, 3.2)), ((-5.6, 3.2), (-6.7, 7.4)), ((9.7, -1.4), (5.6, -3.2)), ((5.6, -3.2), (6.7, -7.4))]:
        pts.append((a, b))
    return pts


def seg_dist(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - ax - t * dx, py - ay - t * dy)


def render(size):
    s = size / 512
    segs = [((ax * 9 * s + 256 * s, ay * 9 * s + 226 * s), (bx * 9 * s + 256 * s, by * 9 * s + 226 * s))
            for (ax, ay), (bx, by) in segments()]
    half_w = 1.7 * 9 * s / 2
    rows = []
    for y in range(size):
        row = bytearray([0])
        f = y / (size - 1)
        bg = [round(TOP[i] + (BOTTOM[i] - TOP[i]) * f) for i in range(3)]
        for x in range(size):
            cx, cy = x + 0.5, y + 0.5
            # full-bleed square (maskable icons get rounded by the OS)
            d = min(seg_dist(cx, cy, ax, ay, bx, by) for (ax, ay), (bx, by) in segs)
            a = max(0.0, min(1.0, half_w - d + 0.5))   # anti-aliased stroke coverage
            px = [round(bg[i] * (1 - a) + 255 * a) for i in range(3)]
            row += bytes(px)
        rows.append(bytes(row))
    raw = b"".join(rows)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) \
        + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    (OUT / f"icon-{size}.png").write_bytes(png)
    print("wrote", OUT / f"icon-{size}.png")


if __name__ == "__main__":
    for n in (192, 512):
        render(n)
