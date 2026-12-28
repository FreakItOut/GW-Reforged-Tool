# resources/ — brand & packaging assets

App icon assets for **GW Reforged Tool** (brand mark **REFORGED**).

## Files

| File | Format | Purpose |
|---|---|---|
| `icon.svg` | SVG, `viewBox="0 0 32 32"`, 512×512 intrinsic | Vector master / source of truth. Mirrors the in-app `LogoMark` (`src/renderer/src/components/Logo.tsx`). **Not shipped** in the packaged app. |
| `icon.png` | PNG, 512×512, 8-bit RGBA, transparent outside the rounded tile | Linux icon (`electron-builder.yml` `linux.icon`), fallback tray/window icon, docs/marketing. |
| `icon.ico` | ICO, 7 entries — 16, 24, 32, 48, 64, 128 (32 bpp BMP/DIB), 256 (32 bpp PNG) | Windows installer, executable, shortcut, taskbar and tray icon (`win.icon`, `extraResources`). |

`icon.png`/`icon.ico` are generated; do not hand-edit them.

## Provenance

- **Design source:** `docs/DESIGN_SYSTEM.md` §1 (Brand) and `src/renderer/src/components/Logo.tsx` (`LogoMark`):
  a rounded square tile (30×30 in a 32×32 viewBox, `rx=9`) filled with the gold gradient
  `#f7dda4 → #e4b45e (48%) → #a8742a` plus a white radial highlight (`cx .25`, `cy .12`, `r .9`,
  opacity `.38 → 0` at 55%), a `rgba(255,255,255,.28)` 0.8u hairline border, a dark ink (#221706)
  diamond rune frame (1.5u stroke, round joins, 0.82 opacity), a dark flame and a `#f3cf8a` inner
  flame. Original geometric artwork only — no ArenaNet/NCSoft assets, no third-party artwork.
- **Generator:** `scripts/build-icons.mjs` (pure Node ≥ 22, zero npm dependencies). It holds the same
  geometry constants as `LogoMark`, writes the three files above, and rasterises with N×N
  supersampling and analytic layer coverage (gradient tile → radial shine → hairline border → rune →
  flame → inner flame).
- **Optical sizing:** at 16 px and 24 px the flame is scaled 82 % / 90 % around `(16, 17.2)` and the
  rune stroke is slightly heavier so the mark stays legible; at 32 px and above (including the 256 px
  ICO entry and the 512 px PNG) the mark is pixel-faithful to `LogoMark`.
- **ICO encoding:** sizes ≤ 128 are written as 32 bpp BGRA DIB entries with an AND mask (maximum
  compatibility with the Windows shell, NSIS and `rcedit`); the 256 px entry is PNG-compressed per the
  Windows Vista+ convention.
- **Determinism:** no timestamps, no randomness, fixed zlib settings — regenerating yields
  byte-identical files.

## Regenerate

From the repository root:

```powershell
# Rebuild icon.svg, icon.png and icon.ico
node scripts/build-icons.mjs

# Verify the committed files match the generator output and are structurally valid
node scripts/build-icons.mjs --check
```

The generator prints the PNG dimensions and the ICO directory as a sanity check, for example:

```
icon.png: 512×512 RGBA (8-bit, colour type 6)
icon.ico: 7 entries → 16×16 32bpp/bmp (1128 B), 24×24 32bpp/bmp (2440 B), 32×32 32bpp/bmp (4264 B), 48×48 32bpp/bmp (9640 B), 64×64 32bpp/bmp (16936 B), 128×128 32bpp/bmp (67624 B), 256×256 32bpp/png (25233 B)
icon.svg: 1632 bytes, viewBox 0 0 32 32
```

## Where the packaged app reads the icon

`electron-builder.yml` maps `extraResources: resources → resources` with a filter of `icon.ico` and
`icon.png`. In a packaged build the runtime paths are:

```
<installDir>/resources/resources/icon.ico   →  join(process.resourcesPath, 'resources', 'icon.ico')
<installDir>/resources/resources/icon.png   →  join(process.resourcesPath, 'resources', 'icon.png')
```

See `docs/DEVOPS.md` for the full runtime path contract and verification commands.
