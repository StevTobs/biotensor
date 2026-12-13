// Static checks on the built site (dist/). Run after `npm run build`: npm run verify
// Checks: internal links resolve, every i18n element has EN + TH, no prices, legal drafts and account pages are noindex,
// token pages send no Referer,
// downloads stay closed (BT-02.01.32), every page has title + description.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const files = [];
const walk = (dir) => {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    statSync(p).isDirectory() ? walk(p) : files.push(p);
  }
};
walk(dist);
const html = files.filter((f) => f.endsWith('.html'));
const errors = [];
const resolves = (href) => {
  const path = decodeURIComponent(href.split(/[?#]/)[0]);
  if (path === '') return true;
  const p = join(dist, path);
  return (
    (existsSync(p) && statSync(p).isFile()) || existsSync(join(p, 'index.html'))
  );
};
const decode = (s) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');

for (const file of html) {
  const page = '/' + relative(dist, file).split('\\').join('/');
  const s = readFileSync(file, 'utf8');
  for (const [, href] of s.matchAll(/(?:href|src)="([^"]+)"/g)) {
    if (/^(https?:|mailto:|tel:|#|data:)/.test(href)) continue;
    if (!resolves(href)) errors.push(`${page}: broken link ${href}`);
  }
  for (const [tag] of s.matchAll(/<[^>]*data-i18n[^>]*>/g)) {
    const en = tag.match(/data-en="([^"]*)"/)?.[1];
    const th = tag.match(/data-th="([^"]*)"/)?.[1];
    if (!en || !th)
      errors.push(
        `${page}: i18n element missing EN or TH: ${tag.slice(0, 80)}`,
      );
  }
  const text = decode(
    s.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ''),
  );
  if (/\d[\d,.]*\s*(บาท|THB|USD)|(฿|\$|THB|USD)\s?\d/.test(text))
    errors.push(`${page}: looks like a price is shown`);
  if (!/<title>[^<]+<\/title>/.test(s)) errors.push(`${page}: missing <title>`);
  if (!/<meta name="description" content="[^"]+"/.test(s))
    errors.push(`${page}: missing meta description`);
  const noindex = s.includes('<meta name="robots" content="noindex"');
  const mustNoindex =
    page.startsWith('/legal/') ||
    page.startsWith('/account/') ||
    page === '/404.html';
  if (mustNoindex && !noindex)
    errors.push(`${page}: draft/account/404 page must be noindex`);
  if (!mustNoindex && noindex) errors.push(`${page}: unexpected noindex`);
  // Pages that receive one-time tokens in ?token= must not leak them in Referer (BT-03.01.50).
  if (
    /^\/account\/(verify|reset)\//.test(page) &&
    !s.includes('<meta name="referrer" content="no-referrer"')
  )
    errors.push(`${page}: token page must set referrer no-referrer`);
  if (/href="[^"]+\.(exe|msi|dmg|zip|deb|appimage)"/i.test(s))
    errors.push(`${page}: download link present while downloads are closed`);
}
const sitemap = readFileSync(join(dist, 'sitemap.xml'), 'utf8');
if (sitemap.includes('/legal/'))
  errors.push('sitemap.xml: contains legal drafts');

console.log(
  `Checked ${html.length} HTML pages, sitemap entries: ${(sitemap.match(/<loc>/g) || []).length}`,
);
if (errors.length) {
  console.error(errors.join('\n'));
  console.error(`FAIL: ${errors.length} problem(s)`);
  process.exit(1);
}
console.log('PASS');
