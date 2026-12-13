/**
 * End-to-end tests of the built app (BT-04.01.01): real Electron, real windows, real app:// protocol.
 * Run with `npm run test:e2e` (builds first).
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

const APP_DIR = path.resolve(__dirname, '..', '..');
const VERSION = (JSON.parse(readFileSync(path.join(APP_DIR, 'package.json'), 'utf8')) as { version: string })
  .version;
const SHOTS = path.join(APP_DIR, 'evidence', 'tmp');

async function launch(userData: string): Promise<ElectronApplication> {
  const env = { ...process.env, BT_FORGE_USER_DATA_DIR: userData } as Record<string, string>;
  delete env['VITE_DEV_SERVER_URL'];
  delete env['ELECTRON_RUN_AS_NODE'];
  return electron.launch({ args: [APP_DIR], env, cwd: APP_DIR });
}

async function mainWindow(app: ElectronApplication): Promise<Page> {
  await expect
    .poll(
      async () =>
        app.windows().some((w) => w.url().endsWith('/index.html') || w.url().includes('/index.html#')),
      {
        timeout: 20_000,
      },
    )
    .toBe(true);
  const page = app.windows().find((w) => w.url().includes('/index.html'))!;
  await page.waitForSelector('h1');
  // The splash closes at least 600 ms after it appeared; wait so tests start from the normal state.
  await expect
    .poll(async () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), {
      timeout: 20_000,
    })
    .toBe(1);
  return page;
}

let userData: string;
let app: ElectronApplication;
let page: Page;
const consoleErrors: string[] = [];

test.beforeEach(async () => {
  userData = mkdtempSync(path.join(tmpdir(), 'bt-forge-e2e-'));
  consoleErrors.length = 0;
  app = await launch(userData);
  app.on('window', (w) => w.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text())));
  page = await mainWindow(app);
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
});

test.afterEach(async () => {
  await app.close().catch(() => {});
  rmSync(userData, { recursive: true, force: true });
});

test('splash closes and the main window shows the shell', async () => {
  await expect
    .poll(async () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), {
      timeout: 10_000,
    })
    .toBe(1);
  const visible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible());
  expect(visible).toBe(true);
  expect(page.url()).toMatch(/^app:\/\/forge\/index\.html/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('หน้าหลัก');
  await expect(page.getByTestId('status-version')).toHaveText(`v${VERSION}`);
  await expect(page.getByText('Development')).toHaveCount(0);
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.01-home.png') });
  expect(consoleErrors).toEqual([]);
});

test('every area opens from the navigation', async () => {
  for (const [label, step] of [
    ['Dataset', 'BT-04.03'],
    ['Annotation', 'BT-04.04'],
    ['Training', 'BT-04.05'],
    ['Evaluation', 'BT-04.06'],
    ['Workflow', 'BT-04.07'],
    ['Export', 'BT-05.01'],
    ['Hardware', 'BT-04.02'],
    ['ตั้งค่า', 'BT-04.01.15'],
  ] as const) {
    await page.getByRole('link', { name: label, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(label);
    await expect(page.getByText(`ยังไม่พร้อมใช้งาน · ${step}`)).toBeVisible();
  }
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.01-settings.png') });
  expect(consoleErrors).toEqual([]);
});

test('renderer is sandboxed: no Node.js, only the fixed bridge', async () => {
  const result = await page.evaluate(() => ({
    require: typeof (globalThis as Record<string, unknown>)['require'],
    process: typeof (globalThis as Record<string, unknown>)['process'],
    bridge: Object.keys(window.forge ?? {}).sort(),
    shellKeys: Object.keys(window.forge?.shell ?? {}).sort(),
    frozen: Object.isFrozen(window.forge),
  }));
  expect(result).toEqual({
    require: 'undefined',
    process: 'undefined',
    bridge: ['app', 'shell'],
    shellKeys: ['openExternal', 'rendererReady'],
    frozen: true,
  });
  // contextIsolation: bridge functions are proxies created by contextBridge, not the preload's own functions.
  const isolated = await page.evaluate(() =>
    Function.prototype.toString.call(window.forge!.app.getInfo).includes('[native code]'),
  );
  expect(isolated).toBe(true);
});

test('content security policy blocks inline script and the protocol serves CSP', async () => {
  const blocked = await page.evaluate(async () => {
    const violation = new Promise<string>((resolve) =>
      document.addEventListener('securitypolicyviolation', (e) => resolve(e.violatedDirective), {
        once: true,
      }),
    );
    const s = document.createElement('script');
    s.textContent = 'window.__pwned = true';
    document.body.appendChild(s);
    return {
      directive: await violation,
      pwned: (window as unknown as Record<string, unknown>)['__pwned'] === true,
    };
  });
  expect(blocked.pwned).toBe(false);
  expect(blocked.directive).toMatch(/script-src/);
  const header = await page.evaluate(async () =>
    (await fetch('app://forge/index.html')).headers.get('content-security-policy'),
  );
  expect(header).toContain("script-src 'self'");
  expect(header).not.toContain('unsafe');
});

test('app:// protocol refuses files outside the app folder', async () => {
  const statuses = await page.evaluate(async () => {
    const urls = [
      'app://forge/..%2f..%2fpackage.json',
      'app://forge/assets/..%2f..%2f..%2fpackage.json',
      'app://forge/nope.js',
    ];
    return Promise.all(urls.map(async (u) => (await fetch(u)).status));
  });
  expect(statuses).toEqual([404, 404, 404]);
});

test('new windows, outside navigation and device permissions are refused', async () => {
  const popup = await page.evaluate(() => window.open('https://evil.example/') === null);
  expect(popup).toBe(true);
  await page.evaluate(() => {
    window.location.href = 'https://evil.example/';
  });
  await page.waitForTimeout(500);
  expect(page.url()).toMatch(/^app:\/\/forge\//);
  const camera = await page.evaluate(async () => {
    try {
      await navigator.mediaDevices.getUserMedia({ video: true });
      return 'granted';
    } catch (e) {
      return (e as Error).name;
    }
  });
  expect(camera).not.toBe('granted');
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  const refused = await page.evaluate(() => window.forge!.shell.openExternal('https://evil.example/'));
  expect(refused).toBe(false);
});

test('window size is remembered without drifting, and a damaged state file falls back to the default', async () => {
  const content = () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getContentBounds());
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentBounds({ x: 40, y: 40, width: 1100, height: 720 }),
  );
  const before = await content();
  const sizes: { width: number; height: number }[] = [];
  for (let i = 0; i < 2; i++) {
    await app.close();
    app = await launch(userData);
    page = await mainWindow(app);
    sizes.push(await content());
  }
  // No growth between restarts. At fractional display scaling (125 %, 150 %) one pixel of rounding is expected
  // once, but it must not accumulate.
  expect(sizes[1]).toEqual(sizes[0]);
  for (const s of sizes) {
    expect(Math.abs(s.width - before.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(s.height - before.height)).toBeLessThanOrEqual(2);
  }

  await app.close();
  writeFileSync(path.join(userData, 'window-state.json'), '{not json');
  app = await launch(userData);
  page = await mainWindow(app);
  const fallback = await content();
  expect(fallback.width).toBeGreaterThanOrEqual(1024);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

test('a second copy of the app exits and focuses the first one', async () => {
  const electronPath = (await import('electron')).default as unknown as string;
  const env = { ...process.env, BT_FORGE_USER_DATA_DIR: userData } as Record<string, string>;
  delete env['ELECTRON_RUN_AS_NODE'];
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(electronPath, [APP_DIR], { env, stdio: 'ignore' });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('second instance did not exit'));
    }, 15_000);
    child.on('exit', (c) => {
      clearTimeout(timer);
      resolve(c);
    });
  });
  expect(code).toBe(0);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});
