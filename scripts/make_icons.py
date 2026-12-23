"""Generate the PWA PNG icons that match static/icons/icon.svg."""

import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "static" / "icons"

YELLOW = (255, 235, 59)
BLACK = (0, 0, 0)


def write_png(path: Path, size: int) -> None:
    pixels = []
    border = max(4, round(size * 0.055))
    # dumbbell geometry, proportions taken from the SVG icon
    bar = (0.367, 0.453, 0.633, 0.547)          # x0, y0, x1, y1
    plates = [
        (0.164, 0.383, 0.258, 0.617),
        (0.258, 0.320, 0.367, 0.680),
        (0.633, 0.320, 0.742, 0.680),
        (0.742, 0.383, 0.836, 0.617),
    ]

    def inside(px: float, py: float) -> bool:
        f = size
        if px < border or py < border or px >= f - border or py >= f - border:
            return True
        for x0, y0, x1, y1 in [bar, *plates]:
            if x0 * f <= px < x1 * f and y0 * f <= py < y1 * f:
                return True
        return False

    for y in range(size):
        row = []
        for x in range(size):
            row.append(BLACK if inside(x + 0.5, y + 0.5) else YELLOW)
        pixels.append(row)

    raw = b"".join(b"\x00" + bytes(v for px in row for v in px) for row in pixels)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw, 9))
    png += chunk(b"IEND", b"")
    path.write_bytes(png)
    print(f"wrote {path} ({size}x{size})")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    write_png(OUT / "icon-192.png", 192)
    write_png(OUT / "icon-512.png", 512)
