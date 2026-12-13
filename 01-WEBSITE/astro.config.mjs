import { defineConfig } from 'astro/config';

// Real domain is set at build time (BT-02.01.23). Without SITE_URL, canonical / sitemap URLs are omitted.
export default defineConfig({
  site: process.env.SITE_URL || undefined
});
