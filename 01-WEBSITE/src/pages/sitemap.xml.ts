import type { APIRoute } from 'astro';

// Routes come from page files, so new pages are added automatically. Legal drafts and 404 are excluded (noindex).
const pages = Object.keys(import.meta.glob('./**/index.astro'))
  .map((file) => file.replace(/^\.\//, '/').replace(/index\.astro$/, ''))
  .filter((route) => !route.startsWith('/legal/'))
  .sort();

export const GET: APIRoute = ({ site }) => {
  const urls = site
    ? pages.map((route) => `  <url><loc>${new URL(route, site).href}</loc></url>`).join('\n')
    : '';
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
  return new Response(body, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
};
