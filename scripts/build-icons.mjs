#!/usr/bin/env node
/**
 * build-icons.mjs — reproducibly generates the GW Reforged Tool brand assets
 * from the same vector geometry as the in-app mark (`src/renderer/src/components/Logo.tsx`).
 *
 * Outputs (all deterministic, pure Node, no dependencies):
 *   resources/icon.svg   vector master (32×32 viewBox, mirrors LogoMark exactly)
 *   resources/icon.png   512×512 RGBA (transparent outside the rounded tile)
 *   resources/icon.ico   multi-size Windows icon: 16, 24, 32, 48, 64, 128 (BMP), 256 (PNG)
 *
 * Usage:
 *   node scripts/build-icons.mjs           # (re)write the three files
 *   node scripts/build-icons.mjs --check   # verify files exist, match generator output and are valid
 *
 * Brand source (docs/DESIGN_SYSTEM.md §1): "REFORGED" monogram in a rounded square,
 * gold gradient (#f7dda4 → #e4b45e → #a8742a) on a dark ink diamond rune frame (#221706)
 * with a two-tone flame. No ArenaNet artwork is used.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'resources');

// ───────────────────────────── geometry (mirror of Logo.tsx) ─────────────────────────────
const VIEWBOX = 32;

const TILE = { x: 1, y: 1, w: 30, h: 30, rx: 9 };
const TILE_GRADIENT = {
  x1: 4,
  y1: 2,
  x2: 28,
  y2: 30,
  stops: [
    [0, [0xf7, 0xdd, 0xa4]],
    [0.48, [0xe4, 0xb4, 0x5e]],
    [1, [0xa8, 0x74, 0x2a]],
  ],
};
const TILE_SHINE = { cx: 0.25, cy: 0.12, r: 0.9, alpha: 0.38, end: 0.55 };
const TILE_BORDER = { x: 1.5, y: 1.5, w: 29, h: 29, rx: 8.5, strokeWidth: 0.8, color: [255, 255, 255], alpha: 0.28 };
const RUNE = { points: [[16, 5.4], [26.2, 16], [16, 26.6], [5.8, 16]], strokeWidth: 1.5, color: [0x22, 0x17, 0x06], alpha: 0.82 };
const FLAME_D =
  'M16 8.6 C18.7 11.7 21.2 13.4 21.2 17.3 C21.2 20.4 18.9 22.9 16 22.9 C13.1 22.9 10.8 20.4 10.8 17.3 ' +
  'C10.8 15.2 12.1 13.7 13.6 12.4 C13.4 13.9 14 14.9 15 15.3 C14.3 12.7 15 10.3 16 8.6 Z';
const FLAME_COLOR = [0x22, 0x17, 0x06];
const INNER_FLAME_D =
  'M16 14.6 C17.3 16.2 18.4 17.1 18.4 18.9 C18.4 20.4 17.3 21.5 16 21.5 C14.7 21.5 13.6 20.4 13.6 18.9 ' +
  'C13.6 17.6 14.4 16.8 15.2 16.1 C15.3 16.8 15.6 17.2 16.1 17.4 C15.8 16.4 15.8 15.4 16 14.6 Z';
const INNER_FLAME_COLOR = [0xf3, 0xcf, 0x8a];

/** Windows icon sizes, in the order they are written to the ICO directory. */
export const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
export const PNG_SIZE = 512;

// ───────────────────────────── SVG master ─────────────────────────────
export function buildSvg() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${PNG_SIZE}" height="${PNG_SIZE}" viewBox="0 0 ${VIEWBOX} ${VIEWBOX}" role="img" aria-labelledby="title desc">
  <title id="title">GW Reforged Tool</title>
  <desc id="desc">REFORGED brand mark — gold flame/rune monogram in a rounded square.</desc>
  <defs>
    <linearGradient id="lg" x1="4" y1="2" x2="28" y2="30" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#f7dda4"/>
      <stop offset="0.48" stop-color="#e4b45e"/>
      <stop offset="1" stop-color="#a8742a"/>
    </linearGradient>
    <radialGradient id="ls" cx="0.25" cy="0.12" r="0.9">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.38"/>
      <stop offset="0.55" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect x="1" y="1" width="30" height="30" rx="9" fill="url(#lg)"/>
  <rect x="1" y="1" width="30" height="30" rx="9" fill="url(#ls)"/>
  <rect x="1.5" y="1.5" width="29" height="29" rx="8.5" fill="none" stroke="#ffffff" stroke-opacity="0.28" stroke-width="0.8"/>
  <path d="M16 5.4 L26.2 16 L16 26.6 L5.8 16 Z" fill="none" stroke="#221706" stroke-width="1.5" stroke-linejoin="round" opacity="0.82"/>
  <path d="${FLAME_D}" fill="#221706"/>
  <path d="${INNER_FLAME_D}" fill="#f3cf8a"/>
</svg>
`;
}

// ───────────────────────────── tiny vector helpers ─────────────────────────────
/** Signed distance to a rounded rectangle (negative inside). */
function roundedRectSdf(px, py, rect) {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const hw = rect.w / 2;
  const hh = rect.h / 2;
  const r = rect.rx;
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

/** Minimal absolute-command SVG path parser (M, L, C, Z) → flattened polygon(s). */
function parsePathPolygon(d, curveSteps = 48) {
  const tokens = d.match(/[MLCZ]|-?\d*\.?\d+/g) ?? [];
  const points = [];
  let i = 0;
  let cmd = '';
  let cur = [0, 0];
  while (i < tokens.length) {
    if (/^[MLCZ]$/.test(tokens[i])) {
      cmd = tokens[i++];
      if (cmd === 'Z') continue;
    }
    if (cmd === 'M' || cmd === 'L') {
      const x = Number(tokens[i++]);
      const y = Number(tokens[i++]);
      cur = [x, y];
      points.push(cur);
      if (cmd === 'M') cmd = 'L';
    } else if (cmd === 'C') {
      const c1 = [Number(tokens[i++]), Number(tokens[i++])];
      const c2 = [Number(tokens[i++]), Number(tokens[i++])];
      const end = [Number(tokens[i++]), Number(tokens[i++])];
      const start = cur;
      for (let s = 1; s <= curveSteps; s++) {
        const t = s / curveSteps;
        const mt = 1 - t;
        const x = mt * mt * mt * start[0] + 3 * mt * mt * t * c1[0] + 3 * mt * t * t * c2[0] + t * t * t * end[0];
        const y = mt * mt * mt * start[1] + 3 * mt * mt * t * c1[1] + 3 * mt * t * t * c2[1] + t * t * t * end[1];
        points.push([x, y]);
      }
      cur = end;
    } else {
      i++;
    }
  }
  return points;
}

function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function distanceToSegment(px, py, a, b) {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const wx = px - a[0];
  const wy = py - a[1];
  const len2 = vx * vx + vy * vy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (wx * vx + wy * vy) / len2));
  return Math.hypot(px - (a[0] + t * vx), py - (a[1] + t * vy));
}

function distanceToPolygonOutline(px, py, poly) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const d = distanceToSegment(px, py, poly[i], poly[(i + 1) % poly.length]);
    if (d < best) best = d;
  }
  return best;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function gradientColorAt(x, y) {
  const { x1, y1, x2, y2, stops } = TILE_GRADIENT;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t = ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy);
  t = Math.max(0, Math.min(1, t));
  let lo = stops[0];
  let hi = stops[stops.length - 1];
  for (let i = 0; i < stops.length - 1; i++) {
    if (t >= stops[i][0] && t <= stops[i + 1][0]) {
      lo = stops[i];
      hi = stops[i + 1];
      break;
    }
  }
  const span = hi[0] - lo[0];
  const k = span === 0 ? 0 : (t - lo[0]) / span;
  return [lerp(lo[1][0], hi[1][0], k), lerp(lo[1][1], hi[1][1], k), lerp(lo[1][2], hi[1][2], k)];
}

function shineAlphaAt(x, y) {
  const nx = (x - TILE.x) / TILE.w;
  const ny = (y - TILE.y) / TILE.h;
  const dist = Math.hypot(nx - TILE_SHINE.cx, ny - TILE_SHINE.cy) / TILE_SHINE.r;
  if (dist >= TILE_SHINE.end) return 0;
  return TILE_SHINE.alpha * (1 - dist / TILE_SHINE.end);
}

const FLAME_POLY = parsePathPolygon(FLAME_D);
const INNER_FLAME_POLY = parsePathPolygon(INNER_FLAME_D);

/**
 * Optical sizing: at 16/24 px the flame fills nearly the whole diamond, so the tiny sizes
 * shrink the flame a few percent and keep the rune stroke slightly heavier for legibility.
 * At 32 px and above (including the master PNG/ICO 256) the mark is pixel-faithful to Logo.tsx.
 */
function opticalFor(size) {
  if (size <= 16) return { flameScale: 0.82, runeHalf: 0.7 };
  if (size <= 24) return { flameScale: 0.9, runeHalf: 0.725 };
  return { flameScale: 1, runeHalf: RUNE.strokeWidth / 2 };
}
const FLAME_PIVOT = [16, 17.2];

/** Composite `src` with coverage alpha over premultiplied destination. */
function composite(dst, rgb, alpha) {
  const a = Math.max(0, Math.min(1, alpha));
  if (a <= 0) return;
  for (let c = 0; c < 3; c++) dst[c] = rgb[c] * a + dst[c] * (1 - a);
  dst[3] = a + dst[3] * (1 - a);
}

// ───────────────────────────── rasterizer ─────────────────────────────
/**
 * Renders the mark at `size`×`size` with N×N supersampling and analytic layer coverage.
 * Returns RGBA bytes (straight alpha), row-major, top-down.
 */
export function rasterize(size) {
  const ss = size >= 256 ? 6 : 8;
  const samples = ss * ss;
  const scale = VIEWBOX / size;
  const out = Buffer.alloc(size * size * 4);
  const borderHalf = TILE_BORDER.strokeWidth / 2;
  const optical = opticalFor(size);
  const runeHalf = optical.runeHalf;
  const flameInvScale = 1 / optical.flameScale;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let covTile = 0;
      let covBorder = 0;
      let covRune = 0;
      let covFlame = 0;
      let covInner = 0;

      for (let sy = 0; sy < ss; sy++) {
        const y = (py + (sy + 0.5) / ss) * scale;
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) / ss) * scale;
          const sdfTile = roundedRectSdf(x, y, TILE);
          if (sdfTile <= 0) {
            covTile++;
            const sdfBorder = roundedRectSdf(x, y, TILE_BORDER);
            if (Math.abs(sdfBorder) <= borderHalf) covBorder++;
          }
          if (distanceToPolygonOutline(x, y, RUNE.points) <= runeHalf) covRune++;
          const fx = FLAME_PIVOT[0] + (x - FLAME_PIVOT[0]) * flameInvScale;
          const fy = FLAME_PIVOT[1] + (y - FLAME_PIVOT[1]) * flameInvScale;
          if (pointInPolygon(fx, fy, FLAME_POLY)) covFlame++;
          if (pointInPolygon(fx, fy, INNER_FLAME_POLY)) covInner++;
        }
      }

      const cx = (px + 0.5) * scale;
      const cy = (py + 0.5) * scale;
      const dst = [0, 0, 0, 0];

      // 1. Rounded tile with gold linear gradient.
      composite(dst, gradientColorAt(cx, cy), covTile / samples);
      // 2. Radial highlight (objectBoundingBox of the tile rect).
      composite(dst, [255, 255, 255], shineAlphaAt(cx, cy) * (covTile / samples));
      // 3. Inner hairline border.
      composite(dst, TILE_BORDER.color, TILE_BORDER.alpha * (covBorder / samples));
      // 4. Diamond rune frame (stroke, round joins).
      composite(dst, RUNE.color, RUNE.alpha * (covRune / samples));
      // 5. Flame body + inner highlight.
      composite(dst, FLAME_COLOR, covFlame / samples);
      composite(dst, INNER_FLAME_COLOR, covInner / samples);

      // Un-premultiply to straight RGBA.
      const a = dst[3];
      const o = (py * size + px) * 4;
      if (a > 0) {
        out[o] = Math.round(Math.min(255, dst[0] / a));
        out[o + 1] = Math.round(Math.min(255, dst[1] / a));
        out[o + 2] = Math.round(Math.min(255, dst[2] / a));
        out[o + 3] = Math.round(a * 255);
      }
    }
  }
  return out;
}

// ───────────────────────────── PNG encoder ─────────────────────────────
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([len, typeAndData, crc]);
}

/** Encodes straight-alpha RGBA pixels as an 8-bit truecolour+alpha PNG (filter 0). */
export function encodePng(width, height, rgba) {
  if (rgba.length !== width * height * 4) {
    throw new Error(`encodePng: expected ${width * height * 4} bytes, got ${rgba.length}`);
  }
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type 0 (None)
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

/** Reads width/height from a PNG buffer and validates signature/IHDR. */
export function readPngSize(buf) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(sig)) throw new Error('not a PNG (bad signature)');
  if (buf.toString('ascii', 12, 16) !== 'IHDR') throw new Error('not a PNG (missing IHDR)');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bitDepth: buf[24], colorType: buf[25] };
}

// ───────────────────────────── ICO encoder ─────────────────────────────
/** Builds a 32bpp bottom-up DIB (BITMAPINFOHEADER + BGRA XOR data + 1bpp AND mask) for an ICO entry. */
function buildIcoBitmap(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0); // biSize
  header.writeInt32LE(size, 4); // biWidth
  header.writeInt32LE(size * 2, 8); // biHeight (XOR + AND)
  header.writeUInt16LE(1, 12); // biPlanes
  header.writeUInt16LE(32, 14); // biBitCount
  header.writeUInt32LE(0, 16); // biCompression = BI_RGB
  header.writeUInt32LE(size * size * 4, 20); // biSizeImage
  header.writeInt32LE(0, 24);
  header.writeInt32LE(0, 28);
  header.writeUInt32LE(0, 32);
  header.writeUInt32LE(0, 36);

  const xor = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    const srcY = size - 1 - y; // bottom-up
    for (let x = 0; x < size; x++) {
      const s = (srcY * size + x) * 4;
      const d = (y * size + x) * 4;
      xor[d] = rgba[s + 2]; // B
      xor[d + 1] = rgba[s + 1]; // G
      xor[d + 2] = rgba[s]; // R
      xor[d + 3] = rgba[s + 3]; // A
    }
  }

  const maskStride = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskStride * size);
  for (let y = 0; y < size; y++) {
    const srcY = size - 1 - y; // bottom-up
    for (let x = 0; x < size; x++) {
      const alpha = rgba[(srcY * size + x) * 4 + 3];
      if (alpha === 0) {
        mask[y * maskStride + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  return Buffer.concat([header, xor, mask]);
}

/**
 * Assembles an ICO file. Entries for sizes < 256 are 32bpp DIBs (maximum shell/NSIS compatibility);
 * the 256 px entry is embedded as PNG (standard Windows Vista+ convention).
 */
export function encodeIco(entries) {
  const dir = Buffer.alloc(6 + entries.length * 16);
  dir.writeUInt16LE(0, 0); // reserved
  dir.writeUInt16LE(1, 2); // type: icon
  dir.writeUInt16LE(entries.length, 4);

  let offset = dir.length;
  const blobs = [];
  entries.forEach((entry, index) => {
    const e = 6 + index * 16;
    dir[e] = entry.size >= 256 ? 0 : entry.size; // width (0 = 256)
    dir[e + 1] = entry.size >= 256 ? 0 : entry.size; // height
    dir[e + 2] = 0; // colour count
    dir[e + 3] = 0; // reserved
    dir.writeUInt16LE(1, e + 4); // planes
    dir.writeUInt16LE(32, e + 6); // bit count
    dir.writeUInt32LE(entry.data.length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    blobs.push(entry.data);
    offset += entry.data.length;
  });
  return Buffer.concat([dir, ...blobs]);
}

/** Parses an ICO directory for verification/reporting. */
export function parseIco(buf) {
  if (buf.length < 6) throw new Error('ICO too short');
  const reserved = buf.readUInt16LE(0);
  const type = buf.readUInt16LE(2);
  const count = buf.readUInt16LE(4);
  if (reserved !== 0 || type !== 1) throw new Error('not an ICO (bad header)');
  const entries = [];
  for (let i = 0; i < count; i++) {
    const e = 6 + i * 16;
    const width = buf[e] === 0 ? 256 : buf[e];
    const height = buf[e + 1] === 0 ? 256 : buf[e + 1];
    const bytes = buf.readUInt32LE(e + 8);
    const offset = buf.readUInt32LE(e + 12);
    if (offset + bytes > buf.length) throw new Error(`ICO entry ${i} out of bounds`);
    const isPng = buf.subarray(offset, offset + 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    entries.push({ width, height, bitCount: buf.readUInt16LE(e + 6), bytes, offset, encoding: isPng ? 'png' : 'bmp' });
  }
  return entries;
}

// ───────────────────────────── build all artifacts ─────────────────────────────
export function buildAll() {
  const svg = Buffer.from(buildSvg(), 'utf8');
  const png512 = encodePng(PNG_SIZE, PNG_SIZE, rasterize(PNG_SIZE));
  const icoEntries = ICO_SIZES.map((size) => {
    const rgba = rasterize(size);
    const data = size >= 256 ? encodePng(size, size, rgba) : buildIcoBitmap(size, rgba);
    return { size, data };
  });
  const ico = encodeIco(icoEntries);
  return { svg, png: png512, ico };
}

function verifyArtifacts({ svg, png, ico }) {
  const pngInfo = readPngSize(png);
  if (pngInfo.width !== PNG_SIZE || pngInfo.height !== PNG_SIZE || pngInfo.bitDepth !== 8 || pngInfo.colorType !== 6) {
    throw new Error(`PNG check failed: ${JSON.stringify(pngInfo)}`);
  }
  const entries = parseIco(ico);
  const sizes = entries.map((e) => e.width);
  if (JSON.stringify(sizes) !== JSON.stringify(ICO_SIZES)) {
    throw new Error(`ICO sizes mismatch: ${sizes.join(',')}`);
  }
  if (entries.some((e) => e.width !== e.height)) throw new Error('ICO entries must be square');
  if (!svg.toString('utf8').includes('viewBox="0 0 32 32"')) throw new Error('SVG check failed: unexpected viewBox');
  return { pngInfo, entries };
}

function main() {
  const check = process.argv.includes('--check');
  const artifacts = buildAll();
  const report = verifyArtifacts(artifacts);

  const targets = [
    { file: join(OUT_DIR, 'icon.svg'), data: artifacts.svg },
    { file: join(OUT_DIR, 'icon.png'), data: artifacts.png },
    { file: join(OUT_DIR, 'icon.ico'), data: artifacts.ico },
  ];

  if (check) {
    let failed = false;
    for (const t of targets) {
      if (!existsSync(t.file)) {
        console.error(`✗ missing ${t.file}`);
        failed = true;
        continue;
      }
      const onDisk = readFileSync(t.file);
      if (!onDisk.equals(t.data)) {
        console.error(`✗ out of date: ${t.file} (run: node scripts/build-icons.mjs)`);
        failed = true;
      } else {
        console.log(`✓ ${t.file.replace(ROOT + '\\', '').replace(ROOT + '/', '')} (${onDisk.length} bytes)`);
      }
    }
    if (failed) process.exit(1);
  } else {
    mkdirSync(OUT_DIR, { recursive: true });
    for (const t of targets) writeFileSync(t.file, t.data);
    for (const t of targets) console.log(`wrote ${t.file} (${t.data.length} bytes)`);
  }

  console.log(`icon.png: ${report.pngInfo.width}×${report.pngInfo.height} RGBA (${report.pngInfo.bitDepth}-bit, colour type ${report.pngInfo.colorType})`);
  console.log(
    `icon.ico: ${report.entries.length} entries → ` +
      report.entries.map((e) => `${e.width}×${e.height} ${e.bitCount}bpp/${e.encoding} (${e.bytes} B)`).join(', '),
  );
  console.log(`icon.svg: ${artifacts.svg.length} bytes, viewBox 0 0 ${VIEWBOX} ${VIEWBOX}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
