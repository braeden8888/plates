// Generates every app icon and iOS launch image as PNG, with no dependencies.
// The mark is a bumper plate whose ring is split into the three macro colours
// in the proportions of the default targets (165 g protein, 285 g carbs,
// 67 g fat), the same plate the Food tab draws.
//
//   node tools/make-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'docs', 'icons');
fs.mkdirSync(path.join(out, 'splash'), { recursive: true });

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const INK = hex('#161A22');
const FACE = hex('#222834');
const CHALK = hex('#EEF1F5');
const HOLE = hex('#10131A');
const RED = hex('#F0525A');
const BLUE = hex('#4C93F5');
const YELLOW = hex('#C8921E');

// Clockwise from 12 o'clock: protein, carbs, fat, by calories.
const P = 165 * 4, C = 285 * 4, F = 67 * 9, T = P + C + F;
const SEGMENTS = [
  [0, P / T, RED],
  [P / T, (P + C) / T, BLUE],
  [(P + C) / T, 1, YELLOW],
];

// Colour of a point given its offset from the plate centre in plate units
// (1 = outer radius of the ring).
function plateColor(dx, dy, bg) {
  const r = Math.hypot(dx, dy);
  if (r > 1) return bg;
  if (r >= 0.58) {
    // Fraction of a turn, clockwise from 12 o'clock.
    let a = Math.atan2(dx, -dy) / (2 * Math.PI);
    if (a < 0) a += 1;
    const gap = 0.012 / r; // constant-width gap between segments
    for (const [s, e, col] of SEGMENTS) {
      if (a >= s + gap / 2 && a < e - gap / 2) return col;
    }
    return bg;
  }
  if (r >= 0.235) return FACE;
  if (r >= 0.11) return CHALK;
  return HOLE;
}

// width, height in px; plate radius and centre in px.
function render(width, height, radius, cx, cy) {
  const SS = 4; // 4x4 supersampling for anti-aliasing
  const rowLen = width * 3 + 1;
  const raw = Buffer.alloc(rowLen * height);
  for (let y = 0; y < height; y++) {
    raw[y * rowLen] = 0; // filter type: none
    for (let x = 0; x < width; x++) {
      const o = y * rowLen + 1 + x * 3;
      const near = Math.abs(x + 0.5 - cx) <= radius + 2 && Math.abs(y + 0.5 - cy) <= radius + 2;
      if (!near) {
        raw[o] = INK[0]; raw[o + 1] = INK[1]; raw[o + 2] = INK[2];
        continue;
      }
      let rr = 0, gg = 0, bb = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
          const c = plateColor((px - cx) / radius, (py - cy) / radius, INK);
          rr += c[0]; gg += c[1]; bb += c[2];
        }
      }
      const n = SS * SS;
      raw[o] = Math.round(rr / n); raw[o + 1] = Math.round(gg / n); raw[o + 2] = Math.round(bb / n);
    }
  }
  return encodePNG(width, height, raw);
}

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePNG(width, height, raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: RGB, opaque (iOS fills transparency with black)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function writeIcon(name, size, scale = 0.36) {
  fs.writeFileSync(path.join(out, name), render(size, size, size * scale, size / 2, size / 2));
  console.log('icons/' + name);
}

// Home screen icons. iOS uses apple-touch-icon (180 on current iPhones);
// the manifest icons cover Android/desktop installs.
writeIcon('apple-touch-icon-180.png', 180);
writeIcon('apple-touch-icon-167.png', 167);
writeIcon('apple-touch-icon-152.png', 152);
writeIcon('apple-touch-icon-120.png', 120);
writeIcon('icon-192.png', 192);
writeIcon('icon-512.png', 512);
// Maskable: the plate already sits inside the 80% safe zone.
writeIcon('icon-maskable-512.png', 512, 0.32);
writeIcon('favicon-32.png', 32, 0.46);

// Launch images for iOS, portrait. [css width, css height, pixel ratio]
export const SPLASH = [
  [440, 956, 3], // iPhone 16 Pro Max, 17 Pro Max
  [402, 874, 3], // iPhone 16 Pro, 17, 17 Pro
  [420, 912, 3], // iPhone Air
  [430, 932, 3], // iPhone 14 Pro Max, 15/16 Plus, 15 Pro Max
  [393, 852, 3], // iPhone 14 Pro, 15, 15 Pro, 16
  [390, 844, 3], // iPhone 12, 13, 14, 16e
  [428, 926, 3], // iPhone 12/13 Pro Max, 14 Plus
  [375, 812, 3], // iPhone X, XS, 11 Pro, 12/13 mini
  [414, 896, 3], // iPhone XS Max, 11 Pro Max
  [414, 896, 2], // iPhone XR, 11
  [375, 667, 2], // iPhone SE (2nd/3rd gen), 8
  [414, 736, 3], // iPhone 8 Plus
];
for (const [w, h, dpr] of SPLASH) {
  const W = w * dpr, H = h * dpr;
  const name = `splash/launch-${W}x${H}.png`;
  fs.writeFileSync(path.join(out, name), render(W, H, W * 0.16, W / 2, H / 2));
  console.log('icons/' + name);
}
