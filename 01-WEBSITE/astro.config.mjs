import { defineConfig } from 'astro/config';

export default defineConfig({
  site: process.env.SITE_URL || 'https://www.biotensor.tech',
  // Emit fonts and images as files: nginx CSP (font-src 'self') blocks data: URIs.
  vite: { build: { assetsInlineLimit: 0 } },
});
