import { siteUrl, solutions } from '../content/site';

const paths = [
  '/',
  '/products/',
  '/products/vision-forge/',
  '/products/vision-runtime/',
  '/products/tgts/',
  '/download/',
  '/enterprise/',
  '/about/',
  '/case-studies/',
  '/solutions/',
  ...solutions.map((s) => `/solutions/${s.slug}/`),
  '/docs/',
  '/contact/',
];

export function GET() {
  const body =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    paths.map((p) => `  <url><loc>${siteUrl}${p}</loc></url>`).join('\n') +
    '\n</urlset>\n';
  return new Response(body, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
}
