/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * One CSP in the HTML source, adjusted per mode:
 * - dev server: Vite injects CSS as inline <style> and uses a websocket for hot reload;
 * - build: the strict policy (no inline style, no websocket), same as the header set by the main process.
 */
function cspPerMode(): Plugin {
  let serve = false;
  return {
    name: 'bt-csp-per-mode',
    configResolved(config) {
      serve = config.command === 'serve';
    },
    transformIndexHtml(html) {
      return serve
        ? html.replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
        : html.replace(' ws://localhost:*', '');
    },
  };
}

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  root: 'renderer',
  base: './',
  plugins: [react(), cspPerMode()],
  server: { port: 5173, strictPort: true, fs: { allow: [workspaceRoot] } },
  build: {
    outDir: '../dist/renderer',
    emptyOutDir: true,
    // CSP font-src / img-src 'self': never inline assets as data: URLs (see BT-02 font incident).
    assetsInlineLimit: 0,
    sourcemap: true,
    rolldownOptions: {
      input: {
        index: fileURLToPath(new URL('renderer/index.html', import.meta.url)),
        splash: fileURLToPath(new URL('renderer/splash.html', import.meta.url)),
      },
    },
  },
  test: {
    root: '.',
    environment: 'jsdom',
    include: ['tests/unit/**/*.test.{ts,tsx}'],
    setupFiles: ['tests/unit/setup.ts'],
    // Vitest 5's on-disk module cache, when filled by parallel workers on the first run after a change,
    // sometimes gave the setup file and the tests different module instances (jest-dom matchers and
    // cleanup() then went missing in ~100 tests). Transforming afresh each run costs a few seconds.
    fsModuleCache: false,
  },
});
