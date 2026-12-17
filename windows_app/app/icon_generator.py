"""Pure-Python multi-resolution Windows .ico generator for AI Songwriter Studio.

Draws the exact rounded-paper + diagonal-pencil icon from `btnAddLyricSheet`
inside a dark studio rounded square tile, packaged as a standard multi-size
Windows PNG-compressed `.ico` (16x16, 32x32, 48x48, 64x64, 128x128, 256x256).
Zero external dependencies (uses Python stdlib struct + zlib only).
"""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

ICO_SIZES = (16, 32, 48, 64, 128, 256)


def _dist_point_to_segment(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    dx = bx - ax
    dy = by - ay
    len_sq = dx * dx + dy * dy
    if len_sq <= 1e-12:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / len_sq))
    proj_x = ax + t * dx
    proj_y = ay + t * dy
    return math.hypot(px - proj_x, py - proj_y)


def _dist_to_rounded_rect(px: float, py: float, cx: float, cy: float, half_w: float, half_h: float, r: float) -> float:
    qx = abs(px - cx) - (half_w - r)
    qy = abs(py - cy) - (half_h - r)
    ox = max(qx, 0.0)
    oy = max(qy, 0.0)
    return math.hypot(ox, oy) + min(max(qx, qy), 0.0) - r


def _blend_over(dst_r: float, dst_g: float, dst_b: float, dst_a: float, src_r: float, src_g: float, src_b: float, src_a: float) -> tuple[float, float, float, float]:
    out_a = src_a + dst_a * (1.0 - src_a)
    if out_a <= 1e-9:
        return 0.0, 0.0, 0.0, 0.0
    out_r = (src_r * src_a + dst_r * dst_a * (1.0 - src_a)) / out_a
    out_g = (src_g * src_a + dst_g * dst_a * (1.0 - src_a)) / out_a
    out_b = (src_b * src_a + dst_b * dst_a * (1.0 - src_a)) / out_a
    return out_r, out_g, out_b, out_a


def _render_icon_rgba(size: int) -> bytes:
    """Render an anti-aliased RGBA image of the pencil-on-paper icon at `size` x `size`."""
    buf = bytearray(size * size * 4)
    # 2x2 supersampling for crisp anti-aliasing across small 16x16 and large 256x256 sizes
    sub_offsets = (0.25, 0.75)

    # Coordinate transform: map canvas [0, size] -> SVG viewBox [0, 24] with clean outer margin inside tile
    pad = 0.145
    span = 1.0 - 2.0 * pad

    # Paper outline path from btnAddLyricSheet (viewBox 0..24):
    # M12 3 H5 a2 2 0 0 0 -2 2 v14 a2 2 0 0 0 2 2 h14 a2 2 0 0 0 2 -2 v-7
    paper_segments = [
        ((12.0, 3.0), (5.0, 3.0)),
        # top-left corner arc center (5, 5), radius 2, angles -90 -> 180 deg
        ((3.0, 5.0), (3.0, 19.0)),
        # bottom-left corner arc center (5, 19), radius 2
        ((5.0, 21.0), (19.0, 21.0)),
        # bottom-right corner arc center (19, 19), radius 2
        ((21.0, 19.0), (21.0, 12.0)),
    ]

    # Diagonal pencil shaft from (19.875, 4.125) down-left to (9.18, 14.82) + nib triangle
    # Mirrors M18.375 2.625 a1 1 0 0 1 3 3 l-9.013 9.014 ... l-2.873 .84 ... z
    pencil_ax, pencil_ay = 19.875, 4.125
    pencil_bx, pencil_by = 10.65, 13.35
    nib_tip_x, nib_tip_y = 8.45, 15.55

    # Subtle ruled lyric lines inside sheet (matches studio lyric paper look cleanly at >=24px)
    lyric_lines = [
        ((6.5, 9.2), (12.8, 9.2)),
        ((6.5, 12.6), (10.6, 12.6)),
        ((6.5, 16.0), (14.4, 16.0)),
    ]

    stroke_half = 1.05

    def _paper_sdf(vx: float, vy: float) -> float:
        d = 1e9
        for (x1, y1), (x2, y2) in paper_segments:
            d = min(d, _dist_point_to_segment(vx, vy, x1, y1, x2, y2))
        # Rounded corner arcs (radius 2.0 centered at (5,5), (5,19), (19,19))
        # Top-left quadrant
        if vx <= 5.0 and vy <= 5.0:
            d = min(d, abs(math.hypot(vx - 5.0, vy - 5.0) - 2.0))
        # Bottom-left quadrant
        if vx <= 5.0 and vy >= 19.0:
            d = min(d, abs(math.hypot(vx - 5.0, vy - 19.0) - 2.0))
        # Bottom-right quadrant
        if vx >= 19.0 and vy >= 19.0:
            d = min(d, abs(math.hypot(vx - 19.0, vy - 19.0) - 2.0))
        return d

    def _sample(sx_norm: float, sy_norm: float) -> tuple[float, float, float, float]:
        # Background tile: rounded square in normalized [0, 1]
        bg_sdf = _dist_to_rounded_rect(sx_norm, sy_norm, 0.5, 0.5, 0.46, 0.46, 0.14)
        if bg_sdf > 0.025:
            return 0.0, 0.0, 0.0, 0.0
        tile_alpha = max(0.0, min(1.0, 0.5 - bg_sdf * 42.0))
        # Rich dark studio gradient (#1b1d24 top -> #111216 bottom)
        grad_t = max(0.0, min(1.0, sy_norm))
        r = 28.0 * (1.0 - grad_t) + 17.0 * grad_t
        g = 30.0 * (1.0 - grad_t) + 18.0 * grad_t
        b = 38.0 * (1.0 - grad_t) + 23.0 * grad_t
        a = tile_alpha

        # Crisp 1px-ish inner metallic studio border (#3b82f6 -> #3f3f46)
        rim = abs(bg_sdf + 0.016)
        if rim < 0.022:
            rim_cov = max(0.0, min(1.0, (0.022 - rim) * 55.0)) * tile_alpha
            r, g, b, a = _blend_over(r, g, b, a, 76.0, 118.0, 186.0, rim_cov * 0.65)

        # Map into SVG 24x24 coordinates
        vx = ((sx_norm - pad) / span) * 24.0
        vy = ((sy_norm - pad) / span) * 24.0

        # Subtle ruled paper lines (muted slate)
        if size >= 24:
            for (x1, y1), (x2, y2) in lyric_lines:
                dl = _dist_point_to_segment(vx, vy, x1, y1, x2, y2)
                cov = max(0.0, min(1.0, (0.72 - dl) * 2.2)) * tile_alpha
                if cov > 0.0:
                    r, g, b, a = _blend_over(r, g, b, a, 108.0, 116.0, 134.0, cov * 0.65)

        # Paper outline stroke (#f4f4f5 bright zinc)
        dp = _paper_sdf(vx, vy)
        p_cov = max(0.0, min(1.0, (stroke_half - dp) * 2.1)) * tile_alpha
        if p_cov > 0.0:
            r, g, b, a = _blend_over(r, g, b, a, 244.0, 244.0, 246.0, p_cov)

        # Dark halo knockout behind pencil so pencil cleanly crosses over top-right paper space
        d_shaft = _dist_point_to_segment(vx, vy, pencil_ax, pencil_ay, pencil_bx, pencil_by)
        d_nib = _dist_point_to_segment(vx, vy, pencil_bx, pencil_by, nib_tip_x, nib_tip_y)
        d_pencil = min(d_shaft, d_nib)
        halo_cov = max(0.0, min(1.0, (2.35 - d_pencil) * 1.8)) * tile_alpha
        if halo_cov > 0.0:
            r, g, b, a = _blend_over(r, g, b, a, 20.0, 22.0, 28.0, halo_cov * 0.85)

        # Tapered pencil body (blue-silver accent on upper ferrule + crisp white body)
        dx = pencil_bx - pencil_ax
        dy = pencil_by - pencil_ay
        seg_len_sq = dx * dx + dy * dy
        t_shaft = max(0.0, min(1.0, ((vx - pencil_ax) * dx + (vy - pencil_ay) * dy) / seg_len_sq))
        body_half_w = 1.48
        body_cov = max(0.0, min(1.0, (body_half_w - d_shaft) * 2.2)) * tile_alpha
        if body_cov > 0.0:
            # Top eraser/cap accent (#3b82f6 Pro Tools blue) vs crisp pencil barrel (#fafafa)
            if t_shaft < 0.22:
                pr, pg, pb = 96.0, 165.0, 250.0
            else:
                pr, pg, pb = 248.0, 250.0, 252.0
            # Hollow outline feel inside pencil barrel for larger icons
            if size >= 32 and d_shaft < 0.45 and 0.26 < t_shaft < 0.90:
                pr, pg, pb = 42.0, 74.0, 128.0
            r, g, b, a = _blend_over(r, g, b, a, pr, pg, pb, body_cov)

        # Tapered nib triangle from pencil_bx,by down to nib_tip_x,y
        ndx = nib_tip_x - pencil_bx
        ndy = nib_tip_y - pencil_by
        n_len_sq = ndx * ndx + ndy * ndy
        t_nib = ((vx - pencil_bx) * ndx + (vy - pencil_by) * ndy) / n_len_sq
        if -0.08 <= t_nib <= 1.08:
            t_clamped = max(0.0, min(1.0, t_nib))
            target_half = max(0.28, 1.45 * (1.0 - t_clamped))
            nib_cov = max(0.0, min(1.0, (target_half - d_nib) * 2.2)) * tile_alpha
            if nib_cov > 0.0:
                nr, ng, nb = (96.0, 165.0, 250.0) if t_clamped > 0.6 else (248.0, 250.0, 252.0)
                r, g, b, a = _blend_over(r, g, b, a, nr, ng, nb, nib_cov)

        return r, g, b, a

    idx = 0
    for y in range(size):
        for x in range(size):
            ar = ag = ab = aa = 0.0
            for oy in sub_offsets:
                for ox in sub_offsets:
                    sr, sg, sb, sa = _sample((x + ox) / size, (y + oy) / size)
                    ar += sr * sa
                    ag += sg * sa
                    ab += sb * sa
                    aa += sa
            n = 4.0
            aa /= n
            if aa > 1e-6:
                buf[idx] = max(0, min(255, int(round(ar / n / aa))))
                buf[idx + 1] = max(0, min(255, int(round(ag / n / aa))))
                buf[idx + 2] = max(0, min(255, int(round(ab / n / aa))))
                buf[idx + 3] = max(0, min(255, int(round(aa * 255.0))))
            else:
                buf[idx] = buf[idx + 1] = buf[idx + 2] = buf[idx + 3] = 0
            idx += 4

    return bytes(buf)


def _png_chunk(tag: bytes, payload: bytes) -> bytes:
    crc = zlib.crc32(tag + payload) & 0xFFFFFFFF
    return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", crc)


def _encode_png(width: int, height: int, rgba: bytes) -> bytes:
    raw_rows = bytearray()
    stride = width * 4
    for y in range(height):
        raw_rows.append(0)  # Filter type 0 (None)
        start = y * stride
        raw_rows.extend(rgba[start : start + stride])
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), level=9)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )


def build_ico_bytes(sizes: tuple[int, ...] = ICO_SIZES) -> bytes:
    """Build a multi-resolution Windows `.ico` file containing PNG-encoded frames."""
    png_frames: list[tuple[int, bytes]] = []
    for sz in sizes:
        rgba = _render_icon_rgba(sz)
        png_frames.append((sz, _encode_png(sz, sz, rgba)))

    count = len(png_frames)
    header = struct.pack("<HHH", 0, 1, count)
    dir_entries = bytearray()
    offset = 6 + count * 16
    for sz, png in png_frames:
        w_byte = 0 if sz >= 256 else sz
        h_byte = 0 if sz >= 256 else sz
        dir_entries.extend(
            struct.pack(
                "<BBBBHHII",
                w_byte,
                h_byte,
                0,
                0,
                1,
                32,
                len(png),
                offset,
            )
        )
        offset += len(png)

    return header + bytes(dir_entries) + b"".join(png for _, png in png_frames)


def ensure_app_icon(target_path: Path) -> Path:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    ico_bytes = build_ico_bytes()
    tmp = target_path.with_suffix(".ico.tmp")
    tmp.write_bytes(ico_bytes)
    tmp.replace(target_path)
    return target_path


if __name__ == "__main__":
    out = Path(__file__).resolve().parent.parent / "assets" / "app_icon.ico"
    ensure_app_icon(out)
    print(f"Generated {out} ({out.stat().st_size} bytes)")
