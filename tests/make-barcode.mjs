// Writes test barcode PNGs with zxing-wasm's writer (dev dependency).
//   node tests/make-barcode.mjs <digits> <out.png> [format]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareZXingModule, writeBarcode } from 'zxing-wasm/full';

const here = path.dirname(fileURLToPath(import.meta.url));
const wasm = path.join(here, '..', 'node_modules', 'zxing-wasm', 'dist', 'full', 'zxing_full.wasm');

export async function barcodePNG(text, format = 'EAN13') {
  await prepareZXingModule({ overrides: { wasmBinary: fs.readFileSync(wasm).buffer }, fireImmediately: true });
  const out = await writeBarcode(text, { format, scale: 4, addHRT: true });
  if (out.error) throw new Error(out.error);
  return Buffer.from(await out.image.arrayBuffer());
}

if (process.argv[1] && process.argv[1].endsWith('make-barcode.mjs') && process.argv[2]) {
  const buf = await barcodePNG(process.argv[2], process.argv[4] || 'EAN13');
  fs.writeFileSync(process.argv[3], buf);
  console.log('wrote', process.argv[3], buf.length, 'bytes');
}
