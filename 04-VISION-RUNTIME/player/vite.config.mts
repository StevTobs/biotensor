/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const workspaceRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  root: 'renderer',
  base: './',
  plugins: [react()],
  server: { port: 5183, strictPort: true, fs: { allow: [workspaceRoot] } },
  build: {
    outDir: '../dist/renderer',
    emptyOutDir: true,
    // CSP font-src / img-src 'self': never inline assets as data: URLs
    assetsInlineLimit: 0,
    sourcemap: false,
  },
  test: {
    root: '.',
    environment: 'jsdom',
    include: ['tests/unit/**/*.test.{ts,tsx}'],
    setupFiles: ['tests/unit/setup.ts'],
    fsModuleCache: false,
  },
});
