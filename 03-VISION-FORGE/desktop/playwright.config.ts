import { defineConfig } from '@playwright/test';

// Test helpers run Python scripts that print Thai project paths. Without UTF-8 mode Python writes stdout in the
// Windows ANSI code page (cp1252 on CI runners) and fails. The app sets the same for its engine host (engine.ts).
process.env.PYTHONUTF8 = '1';
process.env.PYTHONIOENCODING = 'utf-8';

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.e2e.ts',
  // Each test starts the real app, engine and (often) a second app; 60 s was too tight on a loaded machine.
  timeout: 120_000,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: 'test-results',
});
