// Export PNG renditions of the final logo SVGs (BT-01.02.05 / BT-01.02.06).
// Uses sharp from the website's node_modules. Run from the workspace root:
//   node 07-SHARED/brand-assets/tools/export_png.mjs
// Then build the .ico files with: python 07-SHARED/brand-assets/tools/build_ico.py
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const sharp = createRequire(join(root, '01-WEBSITE/package.json'))('sharp');
const logo = join(root, '07-SHARED/brand-assets/logo');
const out = join(logo, 'png');
mkdirSync(out, { recursive: true });

const render = (file, width, name) =>
  sharp(readFileSync(join(logo, file)), { density: 72 * Math.max(1, width / 64) })
    .resize({ width })
    .png({ compressionLevel: 9 })
    .toFile(join(out, name));

const jobs = [];
for (const v of ['light', 'dark', 'mono-black', 'mono-white']) {
  for (const w of [488, 976, 1952]) jobs.push(render(`biotensor-logo-horizontal-${v}.svg`, w, `biotensor-logo-horizontal-${v}-${w}.png`));
  for (const w of [256, 512]) jobs.push(render(`biotensor-mark-${v}.svg`, w, `biotensor-mark-${v}-${w}.png`));
}
// 16-32 px use the simplified icon (no scale ticks) so strokes stay legible.
for (const s of [16, 20, 24, 32, 40, 48, 64, 128, 256, 512, 1024])
  jobs.push(render(s <= 32 ? 'biotensor-app-icon-small.svg' : 'biotensor-app-icon.svg', s, `biotensor-app-icon-${s}.png`));
await Promise.all(jobs);
console.log(`exported ${jobs.length} PNG files to ${out}`);
