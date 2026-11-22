"""Generates the placeholder logo used by the report template."""
import math, struct, sys, zlib

W = H = 256
rows = []
for y in range(H):
    row = bytearray([0])
    for x in range(W):
        dx, dy = x - W / 2, y - H / 2
        r = math.hypot(dx, dy)
        if r < 118:
            t = (x + y) / (W + H)
            px = [int(30 + 40 * t), int(110 + 60 * t), int(80 + 40 * (1 - t)), 255]
            if 70 < r < 84 or (abs(dx) < 14 and abs(dy) < 60):
                px = [255, 255, 255, 255]
            row += bytes(px)
        else:
            row += bytes([0, 0, 0, 0])
    rows.append(bytes(row))

def chunk(tag, data):
    return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)

png = (b'\x89PNG\r\n\x1a\n'
       + chunk(b'IHDR', struct.pack('>IIBBBBB', W, H, 8, 6, 0, 0, 0))
       + chunk(b'IDAT', zlib.compress(b''.join(rows), 9))
       + chunk(b'IEND', b''))
open(sys.argv[1], 'wb').write(png)
