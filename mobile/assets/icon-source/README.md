# App icon source

The icon is a site plan: three zones cut by a path, with one placed observation on it (ink halo, white
ring, magenta dot). Its colours are Contour's Day tokens, which `generate.py` reads from
`contracts/contour.json` (D38):

| Part | Token |
| --- | --- |
| Ground, path and halo | `ink` |
| Zones: tall, upper right, lower right | `line`, `ground`, `edge` |
| Ring | `island` |
| Dot | `accent` |

This artwork is also the brand mark inside both apps (D29). The collector's `Logo` draws it from
`src/ui/brand-artwork.ts`, and the web shows `web/public/icons/icon.svg`. After changing a shape in
`generate.py`, update `brand-artwork.ts` to match: `src/ui/brand-artwork.test.ts` fails until the two,
the web icon and the Android background in `app.config.ts` agree. It also fails after one of these
tokens changes, until the icon files are rebuilt.

| Source | Files | Used for |
| --- | --- | --- |
| `icon.svg` | `../icon.png` | iOS and the Expo default icon: 1024×1024, full bleed, no alpha |
| | `../store/play-icon-512.png` | Google Play listing: 512×512, 32-bit PNG, full square (Play applies the mask) |
| | `web/src/app/apple-icon.png`, `web/public/icons/icon-maskable-512.png` | Web app on an iOS or Android home screen |
| | `web/public/activity-mapper-app-icon.svg` | The full-square icon as an SVG |
| `adaptive-foreground.svg` | `../adaptive-icon.png` | Android adaptive foreground on the ground colour; the mark sits inside the 640px safe circle |
| `adaptive-monochrome.svg` | `../adaptive-icon-monochrome.png` | Android 13+ themed icon: white on transparent, tinted by the system |
| `web/public/icons/icon.svg` | `icon-192.png`, `icon-512.png`, `web/src/app/icon.svg`, `web/src/app/favicon.ico` | The web mark, favicon and install icons, clipped to a rounded square |
| | `preview.png` | iOS, Android circle, Android squircle and themed; then 48, 29 and 16 px, enlarged |

`generate.py` writes all of them. To change the design, edit it and rebuild from `mobile/` (needs
Python 3, Inkscape and ImageMagick; without `--png` it writes only the SVGs and needs only Python):

```bash
python3 assets/icon-source/generate.py --png
```

A new icon reaches a device only after `EXPO_NO_DOTENV=1 pnpm exec expo prebuild` and a rebuild.
