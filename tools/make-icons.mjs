// Draws the app icons, a record with an orange label, as PNG files in app/icons.
// Run from the tools folder:  node make-icons.mjs
import { deflateSync } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';

const OUT = new URL('../app/icons/', import.meta.url);
const BG = [0x14, 0x12, 0x17];
const LABEL = [0xe2, 0x67, 0x3a];

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// The color at (dx, dy) from the center, for a record of radius R. Returns [r, g, b, alpha].
function shade(dx, dy, R, size, { background, grooves }) {
  const bg = background ? [...background, 1] : [0, 0, 0, 0];
  const r = Math.hypot(dx, dy) / R;
  if (r > 1 || r < 0.045) return bg;
  if (r < 0.34) {
    let c = mix(LABEL, [255, 255, 255], Math.max(0, 1 - r / 0.34) * 0.16);
    const mark = Math.hypot(dx / R - 0.11, dy / R + 0.1);
    if (grooves && mark < 0.035) c = mix(c, [255, 255, 255], 0.6);
    return [...c, 1];
  }
  if (r < 0.37) return [0x0b, 0x0a, 0x0d, 1];
  let c = [0x15, 0x13, 0x18];
  if (grooves) {
    const spacing = Math.max(1.3, size / 120);
    c = Math.floor((r * R) / spacing) % 2 ? [0x1d, 0x1b, 0x21] : [0x12, 0x10, 0x14];
  }
  const a = Math.atan2(dy, dx);
  const sheen = Math.max(0, Math.cos(2 * (a + Math.PI / 4))) ** 10 * 0.11;
  c = mix(c, [255, 255, 255], sheen);
  if (r > 0.985) c = mix(c, [0x3a, 0x36, 0x40], 0.8);
  return [...c, 1];
}

// Android's status-bar badge: a white record shape on transparent (Android only uses its outline).
function badgeShade(dx, dy, R) {
  const r = Math.hypot(dx, dy) / R;
  if (r > 1 || r < 0.1 || (r > 0.36 && r < 0.46)) return [0, 0, 0, 0];
  return [255, 255, 255, 1];
}

function draw(size, opts) {
  const S = 4; // samples per pixel side, for smooth edges
  const R = opts.radius * size;
  const c = size / 2;
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const [cr, cg, cb, ca] = (opts.shader || shade)(x + (sx + 0.5) / S - c, y + (sy + 0.5) / S - c, R, size, opts);
          r += cr * ca; g += cg * ca; b += cb * ca; a += ca;
        }
      }
      const i = (y * size + x) * 4;
      px[i] = a ? Math.round(r / a) : 0;
      px[i + 1] = a ? Math.round(g / a) : 0;
      px[i + 2] = a ? Math.round(b / a) : 0;
      px[i + 3] = Math.round((a / (S * S)) * 255);
    }
  }
  return png(size, px);
}

// A minimal PNG encoder: 8-bit RGBA, no filtering.
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size, px) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const icons = [
  ['icon-192.png', 192, { radius: 0.44, background: BG, grooves: true }],
  ['icon-512.png', 512, { radius: 0.44, background: BG, grooves: true }],
  // Android may crop this one to a circle or squircle, so the record stays inside the middle 80%.
  ['icon-maskable-512.png', 512, { radius: 0.36, background: BG, grooves: true }],
  ['apple-touch-icon.png', 180, { radius: 0.41, background: BG, grooves: true }],
  ['favicon-32.png', 32, { radius: 0.48, background: null, grooves: false }],
  ['badge-96.png', 96, { radius: 0.44, shader: badgeShade }],
];

await mkdir(OUT, { recursive: true });
for (const [name, size, opts] of icons) {
  await writeFile(new URL(name, OUT), draw(size, opts));
  console.log('wrote', name);
}
await writeFile(new URL('favicon.svg', OUT), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <circle cx="32" cy="32" r="31" fill="#151318"/>
  <circle cx="32" cy="32" r="26.5" fill="none" stroke="#26232b" stroke-width="1.2"/>
  <circle cx="32" cy="32" r="21.5" fill="none" stroke="#26232b" stroke-width="1.2"/>
  <circle cx="32" cy="32" r="12.5" fill="#e2673a"/>
  <circle cx="32" cy="32" r="2.2" fill="#141217"/>
</svg>
`);
console.log('wrote favicon.svg');
