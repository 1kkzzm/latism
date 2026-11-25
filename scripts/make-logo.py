"""Generates the report template's academic crest (logo.png) and sample plot (convergence.png)."""
from __future__ import annotations

import math
import os
import sys
from PIL import Image, ImageChops, ImageDraw, ImageFont


def cubic_bezier(p0, p1, p2, p3, steps=40):
    pts = []
    for i in range(steps + 1):
        t = i / steps
        u = 1.0 - t
        x = u**3 * p0[0] + 3 * u**2 * t * p1[0] + 3 * u * t**2 * p2[0] + t**3 * p3[0]
        y = u**3 * p0[1] + 3 * u**2 * t * p1[1] + 3 * u * t**2 * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    return pts


def quad_bezier(p0, p1, p2, steps=40):
    pts = []
    for i in range(steps + 1):
        t = i / steps
        u = 1.0 - t
        x = u**2 * p0[0] + 2 * u * t * p1[0] + t**2 * p2[0]
        y = u**2 * p0[1] + 2 * u * t * p1[1] + t**2 * p2[1]
        pts.append((x, y))
    return pts


def shield_polygon(size: int, scale: float = 1.0) -> list[tuple[float, float]]:
    cx, cy = size * 0.50, size * 0.47
    raw = (
        quad_bezier((0.15 * size, 0.12 * size), (0.50 * size, 0.04 * size), (0.85 * size, 0.12 * size), 48)
        + [(0.85 * size, 0.46 * size)]
        + cubic_bezier((0.85 * size, 0.46 * size), (0.85 * size, 0.70 * size), (0.66 * size, 0.84 * size), (0.50 * size, 0.92 * size), 48)[1:]
        + cubic_bezier((0.50 * size, 0.92 * size), (0.34 * size, 0.84 * size), (0.15 * size, 0.70 * size), (0.15 * size, 0.46 * size), 48)[1:]
    )
    if scale == 1.0:
        return raw
    return [(cx + (x - cx) * scale, cy + (y - cy) * scale) for x, y in raw]


def make_mask(size: int, poly: list[tuple[float, float]]) -> Image.Image:
    m = Image.new("L", (size, size), 0)
    ImageDraw.Draw(m).polygon(poly, fill=255)
    return m


def make_logo(out_path: str) -> None:
    S = 2048
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    # Vertical deep-navy gradient clipped to shield silhouette
    top_rgb = (0x26, 0x45, 0xA3)
    bot_rgb = (0x16, 0x29, 0x63)
    grad = Image.new("RGBA", (S, S))
    gd = ImageDraw.Draw(grad)
    y0, y1 = int(0.08 * S), int(0.92 * S)
    for y in range(S):
        t = min(1.0, max(0.0, (y - y0) / max(1, y1 - y0)))
        r = int(top_rgb[0] + (bot_rgb[0] - top_rgb[0]) * t)
        g = int(top_rgb[1] + (bot_rgb[1] - top_rgb[1]) * t)
        b = int(top_rgb[2] + (bot_rgb[2] - top_rgb[2]) * t)
        gd.line([(0, y), (S, y)], fill=(r, g, b, 255))

    outer_mask = make_mask(S, shield_polygon(S, 1.0))
    img = Image.composite(grad, img, outer_mask)

    # Crisp inset white keyline border via mask subtraction
    key_outer = make_mask(S, shield_polygon(S, 0.924))
    key_inner = make_mask(S, shield_polygon(S, 0.902))
    key_ring = ImageChops.subtract(key_outer, key_inner)
    key_layer = Image.new("RGBA", (S, S), (255, 255, 255, 215))
    img = Image.alpha_composite(img, Image.composite(key_layer, Image.new("RGBA", (S, S), (0, 0, 0, 0)), key_ring))

    draw = ImageDraw.Draw(img)

    # Upper 4-point compass star flanked by two thin horizontal rules
    sx, sy = S * 0.50, S * 0.245
    r_out, r_in = S * 0.062, S * 0.017
    star_pts = [
        (sx, sy - r_out),
        (sx + r_in, sy - r_in),
        (sx + r_out, sy),
        (sx + r_in, sy + r_in),
        (sx, sy + r_out),
        (sx - r_in, sy + r_in),
        (sx - r_out, sy),
        (sx - r_in, sy - r_in),
    ]
    draw.polygon(star_pts, fill=(255, 255, 255, 255))

    rule_h = S * 0.0045
    draw.rounded_rectangle([S * 0.265, sy - rule_h, S * 0.395, sy + rule_h], radius=rule_h, fill=(255, 255, 255, 200))
    draw.rounded_rectangle([S * 0.605, sy - rule_h, S * 0.735, sy + rule_h], radius=rule_h, fill=(255, 255, 255, 200))

    # Symmetric open book emblem in crisp white
    # Left page
    left_top = quad_bezier((0.487 * S, 0.425 * S), (0.385 * S, 0.380 * S), (0.270 * S, 0.415 * S), 32)
    left_bot = quad_bezier((0.270 * S, 0.610 * S), (0.385 * S, 0.575 * S), (0.487 * S, 0.625 * S), 32)
    draw.polygon(left_top + left_bot, fill=(255, 255, 255, 255))

    # Right page
    right_top = quad_bezier((0.513 * S, 0.425 * S), (0.615 * S, 0.380 * S), (0.730 * S, 0.415 * S), 32)
    right_bot = quad_bezier((0.730 * S, 0.610 * S), (0.615 * S, 0.575 * S), (0.513 * S, 0.625 * S), 32)
    draw.polygon(right_top + right_bot, fill=(255, 255, 255, 255))

    # Subtle page text rulings in deep navy on each open page
    for offset in (0.052, 0.098, 0.144):
        l_pts = quad_bezier((0.460 * S, (0.425 + offset) * S), (0.385 * S, (0.390 + offset) * S), (0.300 * S, (0.416 + offset) * S), 20)
        r_pts = quad_bezier((0.540 * S, (0.425 + offset) * S), (0.615 * S, (0.390 + offset) * S), (0.700 * S, (0.416 + offset) * S), 20)
        draw.line(l_pts, fill=(0x1C, 0x35, 0x7E, 255), width=int(0.009 * S))
        draw.line(r_pts, fill=(0x1C, 0x35, 0x7E, 255), width=int(0.009 * S))

    # Subtle page-edge / binding chevrons cradling the book below
    for dy, alpha in ((0.0, 225), (0.036 * S, 165)):
        c_left = quad_bezier((0.295 * S, 0.648 * S + dy), (0.395 * S, 0.622 * S + dy), (0.500 * S, 0.678 * S + dy), 24)
        c_right = quad_bezier((0.500 * S, 0.678 * S + dy), (0.605 * S, 0.622 * S + dy), (0.705 * S, 0.648 * S + dy), 24)
        draw.line(c_left + c_right[1:], fill=(255, 255, 255, alpha), width=int(0.011 * S), joint="curve")

    out = img.resize((512, 512), Image.Resampling.LANCZOS)
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    out.save(out_path, format="PNG", optimize=True)


def load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    win = os.environ.get("WINDIR", r"C:\Windows")
    candidates = (
        [
            os.path.join(win, "Fonts", "segoeuib.ttf"),
            os.path.join(win, "Fonts", "arialbd.ttf"),
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        ]
        if bold
        else [
            os.path.join(win, "Fonts", "segoeui.ttf"),
            os.path.join(win, "Fonts", "arial.ttf"),
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        ]
    )
    for path in candidates:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default(size=size)


def draw_dashed_polyline(draw: ImageDraw.ImageDraw, pts: list[tuple[float, float]], fill, width: int, dash: float = 22, gap: float = 14):
    for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
        dist = math.hypot(x2 - x1, y2 - y1)
        if dist == 0:
            continue
        pos = 0.0
        drawing = True
        while pos < dist:
            step = dash if drawing else gap
            nxt = min(dist, pos + step)
            if drawing:
                t1, t2 = pos / dist, nxt / dist
                draw.line(
                    [(x1 + (x2 - x1) * t1, y1 + (y2 - y1) * t1), (x1 + (x2 - x1) * t2, y1 + (y2 - y1) * t2)],
                    fill=fill,
                    width=width,
                )
            pos = nxt
            drawing = not drawing


def make_convergence(out_path: str) -> None:
    W, H = 2200, 1200
    img = Image.new("RGB", (W, H), (255, 255, 255))
    draw = ImageDraw.Draw(img)

    font_tick = load_font(38)
    font_label = load_font(44, bold=True)
    font_legend = load_font(38)

    left, right, top, bottom = 240, 2080, 110, 990
    pw, ph = right - left, bottom - top

    # Horizontal gridlines + Y ticks (0.0 to 1.0)
    y_ticks = [0.0, 0.2, 0.4, 0.6, 0.8, 1.0]
    for val in y_ticks:
        y = bottom - val * ph
        if val > 0:
            draw.line([(left, y), (right, y)], fill="#E2E8F0", width=3)
        draw.line([(left - 14, y), (left, y)], fill="#334155", width=4)
        label = f"{val:.1f}"
        draw.text((left - 28, y), label, fill="#475569", font=font_tick, anchor="rm")

    # X ticks (0 to 50)
    x_ticks = [0, 10, 20, 30, 40, 50]
    for epoch in x_ticks:
        x = left + (epoch / 50.0) * pw
        draw.line([(x, bottom), (x, bottom + 14)], fill="#334155", width=4)
        draw.text((x, bottom + 28), str(epoch), fill="#475569", font=font_tick, anchor="mt")

    # Axes
    draw.line([(left, top), (left, bottom), (right, bottom)], fill="#334155", width=5)

    # Axis titles
    draw.text(((left + right) / 2, bottom + 115), "Training Epoch", fill="#1E293B", font=font_label, anchor="mt")

    # Rotated Y-axis label
    y_lbl = Image.new("RGBA", (600, 100), (255, 255, 255, 0))
    ImageDraw.Draw(y_lbl).text((300, 50), "Validation Loss", fill="#1E293B", font=font_label, anchor="mm")
    y_lbl_rot = y_lbl.rotate(90, expand=True)
    img.paste(y_lbl_rot, (54, (top + bottom) // 2 - y_lbl_rot.height // 2), y_lbl_rot)
    draw = ImageDraw.Draw(img)

    # Data series (epochs 0..50 every 5 epochs)
    epochs = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50]
    baseline = [0.88, 0.71, 0.59, 0.50, 0.44, 0.40, 0.37, 0.35, 0.34, 0.33, 0.325]
    proposed = [0.87, 0.56, 0.38, 0.27, 0.20, 0.16, 0.135, 0.12, 0.11, 0.102, 0.098]

    def to_pts(vals):
        return [(left + (e / 50.0) * pw, bottom - v * ph) for e, v in zip(epochs, vals)]

    base_pts = to_pts(baseline)
    prop_pts = to_pts(proposed)

    draw_dashed_polyline(draw, base_pts, fill="#94A3B8", width=6, dash=24, gap=14)
    for x, y in base_pts:
        r = 11
        draw.ellipse([x - r, y - r, x + r, y + r], fill="#FFFFFF", outline="#64748B", width=5)

    draw.line(prop_pts, fill="#2F4FB3", width=8, joint="curve")
    for x, y in prop_pts:
        r = 12
        draw.ellipse([x - r, y - r, x + r, y + r], fill="#2F4FB3", outline="#FFFFFF", width=4)

    # Compact legend in top-right
    lx0, ly0, lx1, ly1 = right - 380, top + 24, right - 24, top + 168
    draw.rounded_rectangle([lx0, ly0, lx1, ly1], radius=10, fill="#FFFFFF", outline="#CBD5E1", width=3)

    # Legend row 1: Baseline
    ry1 = ly0 + 48
    draw_dashed_polyline(draw, [(lx0 + 28, ry1), (lx0 + 114, ry1)], fill="#94A3B8", width=6, dash=18, gap=10)
    draw.ellipse([lx0 + 62, ry1 - 9, lx0 + 80, ry1 + 9], fill="#FFFFFF", outline="#64748B", width=4)
    draw.text((lx0 + 138, ry1), "Baseline", fill="#475569", font=font_legend, anchor="lm")

    # Legend row 2: Proposed
    ry2 = ly0 + 102
    draw.line([(lx0 + 28, ry2), (lx0 + 114, ry2)], fill="#2F4FB3", width=8)
    draw.ellipse([lx0 + 61, ry2 - 10, lx0 + 81, ry2 + 10], fill="#2F4FB3", outline="#FFFFFF", width=3)
    draw.text((lx0 + 138, ry2), "Proposed", fill="#1E293B", font=font_legend, anchor="lm")

    out = img.resize((1100, 600), Image.Resampling.LANCZOS)
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    out.save(out_path, format="PNG", optimize=True)


if __name__ == "__main__":
    logo_out = sys.argv[1] if len(sys.argv) > 1 else "server/templates/report/files/images/logo.png"
    conv_out = sys.argv[2] if len(sys.argv) > 2 else "server/templates/report/files/images/convergence.png"
    make_logo(logo_out)
    make_convergence(conv_out)
