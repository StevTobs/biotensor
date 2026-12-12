// Generated mirror keeps the existing website-only Docker build context working.
import { readFile, writeFile } from 'node:fs/promises';
const source = new URL(
  '../../07-SHARED/design-system/tokens/tokens.css',
  import.meta.url,
);
const target = new URL('../src/styles/tokens.css', import.meta.url);
const tokens = await readFile(source, 'utf8');
if (process.argv.includes('--check')) {
  if ((await readFile(target, 'utf8')) !== tokens) {
    throw new Error('Design tokens differ. Run node tools/sync-tokens.mjs');
  }
  console.log('Website tokens match the shared design system.');
} else {
  await writeFile(target, tokens);
}
