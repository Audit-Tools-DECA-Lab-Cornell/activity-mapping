"""Draws the Activity Mapper app icon and writes every file made from it, for the phone and the web.

    python3 assets/icon-source/generate.py

Needs Inkscape and ImageMagick. Colours are Contour's Day tokens, read from contracts/contour.json.
README.md lists the files.

The SVGs, the PNGs and favicon.ico are always built together. The drift test reads only the SVGs, so
they are written last: when it passes, the PNGs were rebuilt from the same artwork.
"""

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

SOURCE = Path(__file__).resolve().parent
ASSETS = SOURCE.parent
REPO = ASSETS.parent.parent
WEB = REPO / "web"

DAY = json.loads((REPO / "contracts/contour.json").read_text())["themes"]["day"]
GROUND = DAY["ink"]
ZONES = [(268, 330, 224, 420), (548, 274, 208, 236), (548, 566, 172, 150)]
FILLS = [DAY["line"], DAY["ground"], DAY["edge"]]
CX, CY = 520, 538
HALO, RING, DOT = 128, 98, 64
PATH_D = "M250 700 C 380 690, 430 560, 520 538 S 700 420, 790 300"
CORNER = 230  # the launcher's rounded square, about 22 % of the side

HEAD = '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">'


def rects(fill=None):
    return "".join(
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="52" fill="{fill or f}"/>'
        for (x, y, w, h), f in zip(ZONES, FILLS)
    )


def scaled(inner, s):
    return f'<g transform="translate(512 512) scale({s}) translate(-512 -512)">{inner}</g>'


# The path is the ground's own colour, so it shows only where it cuts a zone.
PATH = f'<path d="{PATH_D}" fill="none" stroke="{GROUND}" stroke-width="44" stroke-linecap="round"/>'
MARKER = (
    f'<circle cx="{CX}" cy="{CY}" r="{HALO}" fill="{GROUND}"/>'
    f'<circle cx="{CX}" cy="{CY}" r="{RING}" fill="{DAY["island"]}"/>'
    f'<circle cx="{CX}" cy="{CY}" r="{DOT}" fill="{DAY["accent"]}"/>'
)
MARK = rects() + PATH + MARKER
ART = f'<rect width="1024" height="1024" fill="{GROUND}"/>' + scaled(MARK, 1.2)

# Full-bleed square: the platform applies its own mask.
icon = HEAD + ART + "</svg>\n"
# The web mark and favicon clip themselves to the rounded square.
rounded = (
    HEAD
    + f'<defs><clipPath id="round"><rect width="1024" height="1024" rx="{CORNER}"/></clipPath></defs>'
    + f'<g clip-path="url(#round)">{ART}</g></svg>\n'
)
# Android adaptive foreground: transparent, inside the 640px safe circle.
foreground = HEAD + scaled(MARK, 0.86) + "</svg>\n"
# Android 13 themed icon: one colour; the path, the marker's halo and its dot are cut out.
cut = (
    f'<path d="{PATH_D}" fill="none" stroke="#000" stroke-width="44" stroke-linecap="round"/>'
    f'<circle cx="{CX}" cy="{CY}" r="{HALO}" fill="#000"/>'
)
mask = (
    '<mask id="cut" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024">'
    f'<rect width="1024" height="1024" fill="#fff"/>{cut}</mask>'
)


def ring(r, sweep):
    return f"M{CX - r} {CY}a{r} {r} 0 1 {sweep} {2 * r} 0a{r} {r} 0 1 {sweep} -{2 * r} 0Z"


themed_ring = f'<path d="{ring(RING, 0)}{ring(DOT, 1)}" fill="#fff" fill-rule="evenodd"/>'
monochrome = (
    HEAD
    + f"<defs>{mask}</defs>"
    + scaled(f'<g mask="url(#cut)">{rects("#fff")}</g>{themed_ring}', 0.86)
    + "</svg>\n"
)

SVGS = {
    SOURCE / "icon.svg": icon,
    SOURCE / "adaptive-foreground.svg": foreground,
    SOURCE / "adaptive-monochrome.svg": monochrome,
    WEB / "public/activity-mapper-app-icon.svg": icon,
    WEB / "public/icons/icon.svg": rounded,
    WEB / "src/app/icon.svg": rounded,
}


def export_pngs():
    magick = shutil.which("magick") or shutil.which("convert")
    if not shutil.which("inkscape") or not magick:
        sys.exit("Building the icons needs Inkscape and ImageMagick on the PATH. Nothing was written.")

    with tempfile.TemporaryDirectory() as folder:
        tmp = Path(folder)

        def render(svg, size):
            """One SVG at one size, with alpha."""
            source, out = tmp / "in.svg", tmp / f"{len(list(tmp.iterdir()))}-{size}.png"
            source.write_text(svg)
            subprocess.run(
                ["inkscape", source, "--export-type=png", f"--export-filename={out}", "-w", str(size)],
                check=True,
                capture_output=True,
            )
            return out

        def save(*args):
            subprocess.run([magick, *map(str, args)], check=True)

        clean = ("-strip", "-define", "png:exclude-chunks=date,time")
        opaque = ("-background", GROUND, "-alpha", "remove", "-alpha", "off")

        # Apple refuses an icon with an alpha channel.
        save(render(icon, 1024), *opaque, *clean, f"PNG24:{ASSETS / 'icon.png'}")
        save(render(icon, 180), *opaque, *clean, f"PNG24:{WEB / 'src/app/apple-icon.png'}")
        # Google Play asks for 32-bit PNG.
        for path in (ASSETS / "store/play-icon-512.png", WEB / "public/icons/icon-maskable-512.png"):
            save(render(icon, 512), *opaque, *clean, f"PNG32:{path}")
        save(render(foreground, 1024), *clean, f"PNG32:{ASSETS / 'adaptive-icon.png'}")
        save(render(monochrome, 1024), *clean, f"PNG32:{ASSETS / 'adaptive-icon-monochrome.png'}")
        for size in (192, 512):
            save(render(rounded, size), *clean, f"PNG32:{WEB / f'public/icons/icon-{size}.png'}")
        save(*(render(rounded, size) for size in (16, 32, 48)), "-strip", WEB / "src/app/favicon.ico")

        # preview.png: iOS, Android circle, Android squircle, themed; then 48, 29 and 16 px, enlarged.
        def tile(x, shape, content):
            return (
                f'<svg x="{x}" y="40" width="360" height="360" viewBox="0 0 1024 1024">'
                f'<defs><clipPath id="t{x}">{shape}</clipPath></defs><g clip-path="url(#t{x})">{content}</g></svg>'
            )

        def fill(colour):
            return f'<rect width="1024" height="1024" fill="{colour}"/>'

        def body(svg):
            return svg.removeprefix(HEAD).removesuffix("</svg>\n")

        circle = '<circle cx="512" cy="512" r="512"/>'
        corner = f'<rect width="1024" height="1024" rx="{CORNER}"/>'
        squircle = '<rect width="1024" height="1024" rx="320"/>'
        # Android crops the outer ring of an adaptive layer: the mask shows the middle 72 of 108 dp.
        zoom = 108 / 72
        themed = body(monochrome).replace('fill="#fff" fill-rule', f'fill="{DAY["ink"]}" fill-rule')
        themed = themed.replace(rects("#fff"), rects(DAY["ink"]))
        sheet = (
            '<svg xmlns="http://www.w3.org/2000/svg" width="1640" height="640" viewBox="0 0 1640 640">'
            f'<rect width="1640" height="640" fill="{DAY["ground"]}"/>'
            + tile(40, corner, body(icon))
            + tile(440, circle, fill(GROUND) + scaled(body(foreground), zoom))
            + tile(840, squircle, fill(GROUND) + scaled(body(foreground), zoom))
            + tile(1240, circle, fill(DAY["ledge"]) + scaled(themed, zoom))
            + "</svg>"
        )
        args = [render(sheet, 1640)]
        for index, size in enumerate((48, 29, 16)):
            small = ("(", render(rounded, size), "-filter", "point", "-resize", "144x144", ")")
            args += [*small, "-geometry", f"+{40 + index * 184}+440", "-composite"]
        save(*args, *clean, f"PNG24:{SOURCE / 'preview.png'}")


export_pngs()
for path, svg in SVGS.items():
    path.write_text(svg)
