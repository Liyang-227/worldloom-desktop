# -*- coding: utf-8 -*-
"""Worldloom brand asset generator (original artwork, no third-party assets).
Outputs SVG files into src/renderer/public/brand/.
Run: py .motion/tools/gen_brand.py
"""
import math
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
BRAND = os.path.join(ROOT, "src", "renderer", "public", "brand")
os.makedirs(BRAND, exist_ok=True)

INK = "#161616"
INK2 = "#5e5c54"
PAPER = "#f1efe7"
PAPER_DEEP = "#e9e6db"
PAPER_DEEP2 = "#dfdccd"
PANEL = "#fbfaf5"
RULE = "#d6d2c4"
RULE_STRONG = "#b9b5a5"
SIGNAL = "#ecff3a"


# ----------------------------------------------------------------------------
# Mark geometry (256 x 256 grid)
# "World ring + warp thread + W": the W's arms are tied into the world ring,
# the centre warp thread drops from the ring into the W's peak.
# ----------------------------------------------------------------------------
TILE_CUT = 48
TILE_PATH = f"M0 0H256V{256 - TILE_CUT}L{256 - TILE_CUT} 256H0Z"


def mark_symbol(color: str, ring: float = 17, w: float = 22, stem: float = 17) -> str:
    return f'''<g fill="none" stroke="{color}" stroke-linecap="butt" stroke-linejoin="miter">
    <circle cx="128" cy="126" r="84" stroke-width="{ring}"/>
    <path d="M128 112 V42" stroke-width="{stem}"/>
    <path d="M68 64 L99 178 L128 112 L157 178 L188 64" stroke-width="{w}"/>
  </g>'''


def mark_dark() -> str:
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" role="img" aria-labelledby="wl-mark-title wl-mark-desc">
  <title id="wl-mark-title">Worldloom 织界标志</title>
  <desc id="wl-mark-desc">墨色切角底块上的酸黄环形世界圈与 W 形经线：世界环 + 织机经线 + W 的融合符号。</desc>
  <path d="{TILE_PATH}" fill="{INK}"/>
  {mark_symbol(SIGNAL)}
</svg>
'''


def mark_light() -> str:
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" role="img" aria-labelledby="wl-mark-light-title wl-mark-light-desc">
  <title id="wl-mark-light-title">Worldloom 织界标志（浅底墨色版）</title>
  <desc id="wl-mark-light-desc">暖纸浅底切角方块上的墨色世界环与 W 形经线符号。</desc>
  <path d="M2 2H254V{254 - 46}L{254 - 46} 254H2Z" fill="{PANEL}" stroke="{INK}" stroke-width="3"/>
  {mark_symbol(INK)}
</svg>
'''


def icon() -> str:
    # Full-bleed ink square with the same bottom-right cut; symbol slightly enlarged for icon legibility.
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" role="img" aria-labelledby="wl-icon-title">
  <title id="wl-icon-title">Worldloom 织界应用图标</title>
  <path d="{TILE_PATH}" fill="{INK}"/>
  {mark_symbol(SIGNAL, ring=18, w=23, stem=18)}
</svg>
'''


# ----------------------------------------------------------------------------
# Wordmark (text based; the welcome page renders the wordmark with HTML fonts)
# ----------------------------------------------------------------------------
def wordmark() -> str:
    font = "'Saira','Microsoft YaHei','PingFang SC','Noto Sans SC',sans-serif"
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 980 168" width="980" height="168" role="img" aria-labelledby="wl-wordmark-title">
  <title id="wl-wordmark-title">Worldloom 织界字标</title>
  <desc id="wl-wordmark-desc">标志 + 宽体大写 WORLDLOOM + 中文 织界。文字使用 Saira（字宽 125%、字重 800）与中文黑体；欢迎页请以 HTML 字体渲染字标，本 SVG 作为静态占位与导出用。</desc>
  <g transform="translate(4 10) scale(0.56)">
    <path d="{TILE_PATH}" fill="{INK}"/>
    {mark_symbol(SIGNAL)}
  </g>
  <text x="176" y="96" font-family="{font}" font-size="106" font-weight="800" font-stretch="125%" letter-spacing="2.4" textLength="770" lengthAdjust="spacingAndGlyphs" fill="{INK}">WORLDLOOM</text>
  <text x="180" y="150" font-family="'Microsoft YaHei','PingFang SC','Noto Sans SC','Saira',sans-serif" font-size="42" font-weight="700" letter-spacing="10" fill="{INK}">织界</text>
  <rect x="308" y="140" width="552" height="3" fill="{INK}"/>
  <rect x="868" y="140" width="62" height="3" fill="{SIGNAL}"/>
</svg>
'''


# ----------------------------------------------------------------------------
# Welcome weave (1600 x 1000, transparent) — left loom/world illustration,
# right half kept calm for the HTML wordmark.
# ----------------------------------------------------------------------------
def contour_rings(cx, cy, base_r, rings, step, seed, gap_deg=26, wobble=1.0):
    out = []
    for i in range(rings):
        r0 = base_r + i * step
        pts = []
        n = 72
        for k in range(n + 1):
            a = math.radians(-gap_deg / 2 + k * (360 - gap_deg) / n + seed * 37 + i * 4)
            r = r0 * (1 + wobble * (
                0.10 * math.sin(3 * a + seed * 1.7 + i * 0.20)
                + 0.055 * math.sin(5 * a + seed * 2.9 - i * 0.15)
                + 0.03 * math.sin(8 * a + seed * 0.6 + i * 0.33)
            ))
            pts.append(f"{cx + r * math.cos(a):.1f} {cy + r * math.sin(a):.1f}")
        d = "M" + " L".join(pts)
        out.append(f'<path d="{d}" fill="none" stroke="{INK}" stroke-width="{2.0 if i < 2 else 1.5}" opacity="{0.115 - i * 0.007:.3f}"/>')
    return "\n      ".join(out)


def weave_band(x0, y0, x1, y1, pitch, rows, seed=0):
    """Small over/under woven swatch: warp lines vertical + weft dashes."""
    out = []
    cols = int((x1 - x0) / pitch)
    for c in range(cols + 1):
        x = x0 + c * pitch
        out.append(f'<line x1="{x}" y1="{y0}" x2="{x}" y2="{y1}" stroke="{INK}" stroke-width="1.4" opacity="0.55"/>')
    for r in range(rows + 1):
        y = y0 + r * (y1 - y0) / rows
        for c in range(cols):
            if (r + c) % 2 == 0:
                xa = x0 + c * pitch + 2.5
                xb = x0 + (c + 1) * pitch - 2.5
                out.append(f'<line x1="{xa:.1f}" y1="{y:.1f}" x2="{xb:.1f}" y2="{y:.1f}" stroke="{INK}" stroke-width="1.8" opacity="0.62"/>')
    return "\n      ".join(out)


def hatch_defs():
    return f'''<pattern id="wl-hatch" width="9.2" height="9.2" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
      <line x1="0" y1="0" x2="0" y2="9.2" stroke="{INK}" stroke-opacity="0.22" stroke-width="1.5"/>
    </pattern>
    <pattern id="wl-hatch-soft" width="9.2" height="9.2" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
      <line x1="0" y1="0" x2="0" y2="9.2" stroke="{INK}" stroke-opacity="0.11" stroke-width="1.2"/>
    </pattern>'''


def welcome_weave() -> str:
    cx, cy, R = 404, 506, 238
    # Warp threads between top and bottom loom beams, removed behind the globe disk + margin.
    warp_xs = [96 + i * 47 for i in range(15)]  # 96..754
    warps = []
    for i, x in enumerate(warp_xs):
        if i % 5 == 2:
            warps.append(f'<line x1="{x}" y1="92" x2="{x}" y2="904" stroke="{INK}" stroke-width="2.4" opacity="0.78"/>')
        elif i == 4 or i == 11:
            warps.append(f'<line x1="{x}" y1="92" x2="{x}" y2="904" stroke="{SIGNAL}" stroke-width="3.2" opacity="1"/>')
        else:
            warps.append(f'<line x1="{x}" y1="92" x2="{x}" y2="904" stroke="{INK}" stroke-width="1.2" opacity="0.34"/>')
    warps = "\n      ".join(warps)

    # Weft rows (long horizontal threads across the loom, interrupted by the globe)
    weft_ys = [200, 262, 324, 386, 448, 510, 572, 634, 696, 758, 820, 882]
    wefts = []
    for j, y in enumerate(weft_ys):
        if 444 <= y <= 570:
            # passes behind the globe: segments left and right of it
            left_x2 = cx - math.sqrt(max(0, R * R - (y - cy) ** 2)) - 18
            right_x1 = cx + math.sqrt(max(0, R * R - (y - cy) ** 2)) + 18
            wefts.append(f'<line x1="60" y1="{y}" x2="{left_x2:.1f}" y2="{y}" stroke="{INK}" stroke-width="1.2" opacity="0.42"/>')
            wefts.append(f'<line x1="{right_x1:.1f}" y1="{y}" x2="800" y2="{y}" stroke="{INK}" stroke-width="1.2" opacity="0.42"/>')
        else:
            wefts.append(f'<line x1="60" y1="{y}" x2="800" y2="{y}" stroke="{INK}" stroke-width="1.2" opacity="0.17"/>')
    wefts = "\n      ".join(wefts)

    # Globe: meridians (ellipses) + parallels (arcs), clipped to the circle
    grid_lines = []
    for k in range(1, 6):
        rx = R * k / 6
        grid_lines.append(f'<ellipse cx="{cx}" cy="{cy}" rx="{rx:.1f}" ry="{R}" fill="none" stroke="{INK}" stroke-width="1.3" opacity="0.26"/>')
    for k in (-0.80, -0.55, -0.28, 0.0, 0.28, 0.55, 0.80):
        yy = cy + R * k
        hw = math.sqrt(max(0, R * R - (R * k) ** 2))
        grid_lines.append(f'<line x1="{cx - hw:.1f}" y1="{yy:.1f}" x2="{cx + hw:.1f}" y2="{yy:.1f}" stroke="{INK}" stroke-width="1.3" opacity="0.26"/>')
    grid = "\n      ".join(grid_lines)

    # Abstract landmasses (original angular shards; not a real map)
    land_a = "M238 356 L318 322 L392 344 L430 396 L402 432 L438 486 L392 534 L346 512 L322 556 L276 540 L262 472 L224 438 Z"
    land_b = "M478 372 L540 338 L606 362 L622 428 L590 468 L602 540 L566 602 L520 586 L498 520 L462 484 L482 430 Z"
    land_c = "M540 652 L608 640 L650 688 L622 748 L560 742 L528 700 Z"
    land_d = "M268 606 L306 592 L330 630 L306 672 L270 660 Z"

    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" width="1600" height="1000" role="img" aria-labelledby="wl-weave-title">
  <title id="wl-weave-title">Worldloom 织界欢迎页主视觉：世界织机</title>
  <desc id="wl-weave-desc">原创插画：一台织机把世界圈当作织物的经线、纬线与织带；左侧为织机与世界环，右侧留白供页面的 HTML 字标叠放。不含文字。</desc>
  <defs>
    {hatch_defs()}
    <clipPath id="wl-globe-clip"><circle cx="{cx}" cy="{cy}" r="{R - 7}"/></clipPath>
    <mask id="wl-warp-mask">
      <rect x="0" y="0" width="1600" height="1000" fill="#fff"/>
      <circle cx="{cx}" cy="{cy}" r="{R + 18}" fill="#000"/>
    </mask>
    <mask id="wl-right-fade">
      <rect x="0" y="0" width="1600" height="1000" fill="#fff"/>
      <rect x="820" y="0" width="780" height="1000" fill="url(#wl-fade-grad)"/>
    </mask>
    <linearGradient id="wl-fade-grad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/>
    </linearGradient>
  </defs>

  <!-- 1. faint ground: full-width warp guide lines, very low contrast -->
  <g opacity="0.5">
    {''.join(f'<line x1="{x}" y1="0" x2="{x}" y2="1000" stroke="{INK}" stroke-width="1" opacity="0.07"/>' for x in range(40, 1600, 80))}
  </g>

  <!-- 2. paper plates behind the loom (hard edges, cut corners, no rounding) -->
  <path d="M56 44 H724 V884 L684 924 H56 Z" fill="{PAPER_DEEP}" opacity="0.55"/>
  <path d="M40 28 H708 V868 L668 908 H40 Z" fill="none" stroke="{RULE}" stroke-width="1.5"/>
  <path d="M664 62 H776 V150 L740 186 H664 Z" fill="{PANEL}" stroke="{RULE}" stroke-width="1.5"/>
  <path d="M664 62 H724 L724 122 L702 144 H664 Z" fill="{SIGNAL}"/>

  <!-- 3. contour lines: top-right and bottom-right corners, low opacity -->
  <g>
    {contour_rings(1584, 6, 96, 6, 34, 2.1)}
    {contour_rings(1612, 1014, 104, 5, 36, 5.3)}
  </g>

  <!-- 4. loom: warp threads (masked out behind the globe) -->
  <g mask="url(#wl-warp-mask)">
    {warps}
    {wefts}
  </g>

  <!-- 5. loom beams: top and bottom, ink, bottom-right cut -->
  <path d="M56 54 H768 V88 L742 114 H56 Z" fill="{INK}"/>
  <path d="M56 886 H744 V902 L720 926 H56 Z" fill="{INK}"/>
  <rect x="56" y="54" width="34" height="4" fill="{SIGNAL}"/>
  <rect x="610" y="54" width="64" height="4" fill="{SIGNAL}"/>
  <g fill="{PANEL}">
    <rect x="96" y="74" width="6" height="6"/><rect x="190" y="74" width="6" height="6"/><rect x="284" y="74" width="6" height="6"/>
    <rect x="378" y="74" width="6" height="6"/><rect x="472" y="74" width="6" height="6"/><rect x="566" y="74" width="6" height="6"/><rect x="660" y="74" width="6" height="6"/>
  </g>

  <!-- 6. the world globe (world ring + meridians + abstract land shards) -->
  <g>
    <circle cx="{cx}" cy="{cy}" r="{R}" fill="{PAPER}" stroke="{INK}" stroke-width="3.5"/>
    <g clip-path="url(#wl-globe-clip)">
      <circle cx="{cx}" cy="{cy}" r="{R - 7}" fill="{PANEL}" opacity="0.65"/>
      {grid}
      <path d="{land_a}" fill="{PAPER_DEEP2}" stroke="{INK}" stroke-width="2"/>
      <path d="{land_b}" fill="{PAPER_DEEP2}" stroke="{INK}" stroke-width="2"/>
      <path d="{land_c}" fill="{INK}" opacity="0.9"/>
      <path d="{land_d}" fill="{PAPER_DEEP}" stroke="{INK}" stroke-width="2"/>
      <!-- cut-corner bead on one region: the "here" mark -->
      <path d="M494 466 H574 V522 L546 550 H494 Z" fill="{SIGNAL}" stroke="{INK}" stroke-width="2"/>
      <path d="M516 486 H548 V500 L536 512 H516 Z" fill="{INK}"/>
    </g>
    <!-- over-globe crossing threads: one yellow warp, one ink weft -->
    <line x1="{cx}" y1="{cy - R - 14}" x2="{cx}" y2="{cy + R + 14}" stroke="{SIGNAL}" stroke-width="3.2"/>
    <line x1="{cx - R - 22}" y1="{cy}" x2="{cx + R + 22}" y2="{cy}" stroke="{INK}" stroke-width="1.6" opacity="0.75"/>
    <rect x="{cx - 4}" y="{cy - R - 14}" width="8" height="14" fill="{INK}"/>
    <rect x="{cx - 4}" y="{cy + R}" width="8" height="14" fill="{INK}"/>
  </g>

  <!-- 7. shuttle + acid-yellow weft thread escaping the loom towards the right -->
  <g>
    <path d="M768 494 H812" stroke="{INK}" stroke-width="1.5" opacity="0.6"/>
    <path d="M812 494 L852 472 H930 L970 494 L930 516 H852 Z" fill="{SIGNAL}" stroke="{INK}" stroke-width="2"/>
    <path d="M846 484 H900 V504 H846 Z" fill="{INK}"/>
    <path d="M900 484 L912 494 L900 504 Z" fill="{PANEL}"/>
    <path d="M970 494 H1600" stroke="{INK}" stroke-width="1.5" opacity="0.14"/>
  </g>

  <!-- 8. woven band at the bottom of the loom -->
  <g>
    <path d="M92 806 H624 V868 L602 890 H92 Z" fill="{PANEL}" stroke="{INK}" stroke-width="1.6"/>
    <g>
      {weave_band(104, 816, 612, 878, 18, 5)}
    </g>
    <path d="M92 806 H624 V813 H92 Z" fill="{INK}"/>
    <rect x="470" y="806" width="52" height="7" fill="{SIGNAL}"/>
  </g>

  <!-- 9. right half: sparse geometric counterweights, calm enough for the wordmark -->
  <g>
    <rect x="832" y="520" width="720" height="1.5" fill="{INK}" opacity="0.22"/>
    <path d="M880 520 H980 V524 L970 534 H880 Z" fill="{SIGNAL}" opacity="0.95"/>
    <!-- cut blocks top-right -->
    <path d="M1428 132 H1530 V200 L1500 230 H1428 Z" fill="{SIGNAL}" stroke="{INK}" stroke-width="2"/>
    <path d="M1356 194 H1410 V248 H1356 Z" fill="none" stroke="{INK}" stroke-width="2"/>
    <path d="M1494 258 H1538 V302 H1494 Z" fill="{INK}"/>
    <!-- hatch shadow bars bottom-right -->
    <path d="M1256 862 H1592 V884 L1570 906 H1256 Z" fill="url(#wl-hatch)" opacity="0.9"/>
    <path d="M1160 906 H1436 V926 H1160 Z" fill="{INK}" opacity="0.9"/>
    <rect x="1408" y="906" width="112" height="20" fill="{SIGNAL}"/>
    <!-- small registration ticks -->
    <g stroke="{INK}" stroke-width="2" opacity="0.6">
      <path d="M832 132 H860 M846 118 V146"/>
      <path d="M1568 686 H1596 M1582 672 V700"/>
    </g>
  </g>
</svg>
'''
    return svg


def welcome_texture() -> str:
    pitch = 40
    segs = []
    for r in range(25):
        y = r * pitch + pitch / 2
        for c in range(40):
            if (r + c) % 2 == 0:
                xa = c * pitch + pitch / 2 + 5
                xb = (c + 1) * pitch + pitch / 2 - 5
                segs.append(f'<line x1="{xa}" y1="{y}" x2="{xb}" y2="{y}" stroke="{INK}" stroke-width="1.2" opacity="0.05"/>')
    for c in range(41):
        op = "0.075" if c % 5 == 0 else "0.04"
        sw = "1.4" if c % 5 == 0 else "1"
        segs.append(f'<line x1="{c * pitch}" y1="0" x2="{c * pitch}" y2="1000" stroke="{INK}" stroke-width="{sw}" opacity="{op}"/>')
    body = "\n  ".join(segs)
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" width="1600" height="1000">
  <!-- Worldloom loom-grid ground texture (tileable): warp verticals + over/under weft dashes, ink at 4-7.5% -->
  <g fill="none">
  {body}
  </g>
</svg>
'''


def write(name, content):
    p = os.path.join(BRAND, name)
    with open(p, "w", encoding="utf-8", newline="\n") as f:
        f.write(content)
    print("wrote", p, len(content), "bytes")


write("worldloom-mark.svg", mark_dark())
write("worldloom-mark-light.svg", mark_light())
write("worldloom-wordmark.svg", wordmark())
write("icon.svg", icon())
write("welcome-weave.svg", welcome_weave())
write("welcome-texture.svg", welcome_texture())
