/**
 * End-to-end tests of the built app (BT-04.01.01): real Electron, real windows, real app:// protocol.
 * The app needs an activated licence to open the shell (BT-04.01.02), so a real local License Server runs
 * and one profile is activated once; every test starts from a copy of that profile.
 * Run with `npm run test:e2e` (builds first; needs `uv sync` in 03-VISION-FORGE/host).
 */
import { spawn } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { APP_DIR, SHOTS, VERSION, activate, launch, mainWindow, newProfile } from './support/app';
import { startLicenseServer, type LicenseServer } from './support/license-server';

let server: LicenseServer;
let template: string;
let userData: string;
let app: ElectronApplication;
let page: Page;
const consoleErrors: string[] = [];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18091);
  template = newProfile();
  const first = await launch(template, server.configPath);
  const p = await mainWindow(first);
  await activate(p, 'sample1@example.com', server.password);
  await first.close();
});

test.afterAll(async () => {
  await server.stop();
  rmSync(template, { recursive: true, force: true });
});

test.beforeEach(async () => {
  userData = newProfile(template);
  consoleErrors.length = 0;
  app = await launch(userData, server.configPath);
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
  // Home Dashboard (BT-04.01.03) for the activated sample Professional licence: values come from the lease.
  const home = page.getByTestId('home-dashboard');
  await expect(home).toBeVisible();
  await expect(page.getByTestId('home-license-state')).toHaveText('ใช้งานได้');
  await expect(page.getByTestId('home-engine')).toHaveText('เชื่อมต่อแล้ว');
  await expect(page.getByTestId('home-workflow-nodes')).toHaveText('AI Node ไม่จำกัด');
  await expect(home.locator('[data-key="forge.export.tensorrt"]')).toHaveAttribute('data-included', 'true');
  await expect(home.locator('[data-key="forge.export.hailo"]')).toHaveAttribute('data-included', 'false');
  await expect(page.getByRole('button', { name: 'สร้าง Project ใหม่' })).toBeEnabled(); // BT-04.01.04
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.03-home-dashboard.png'), fullPage: true });
  await page
    .getByRole('list', { name: 'ขั้นตอนการทำงาน' })
    .getByRole('link', { name: /Training/ })
    .click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Training');
  await page.getByRole('link', { name: 'หน้าหลัก', exact: true }).click();
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.01-home.png') });
  expect(consoleErrors).toEqual([]);
});

test('every area opens from the navigation', async () => {
  // Core pipeline pages are built: without an open Project they ask for one
  for (const label of ['Dataset', 'Annotation', 'Training', 'Evaluation', 'Workflow', 'Export']) {
    await page.getByRole('link', { name: label, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(label);
    await expect(page.getByTestId('work-no-project')).toBeVisible();
  }
  // Hardware (BT-04.02) and Settings (BT-04.01.15) are built and need no Project
  for (const [label, id] of [
    ['Hardware', 'hardware-view'],
    ['ตั้งค่า', 'app-settings'],
  ] as const) {
    await page.getByRole('link', { name: label, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(label);
    // Hardware shows its view only after the engine has probed the machine, which takes over 5 s on CI runners
    await expect(page.getByTestId(id)).toBeVisible({ timeout: 30_000 });
  }
  // No page of the menu is a placeholder any more
  await expect(page.getByText(/ยังไม่พร้อมใช้งาน · BT-/)).toHaveCount(0);
  // Project Settings (BT-04.01.07) is built: without an open Project it says so
  await page.getByRole('link', { name: 'ตั้งค่า Project', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('ตั้งค่า Project');
  await expect(page.getByTestId('project-settings-none')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.01-settings.png') });
  expect(consoleErrors).toEqual([]);
});

test('renderer is sandboxed: no Node.js, only the fixed bridge', async () => {
  const result = await page.evaluate(() => ({
    require: typeof (globalThis as Record<string, unknown>)['require'],
    process: typeof (globalThis as Record<string, unknown>)['process'],
    bridge: Object.keys(window.forge ?? {}).sort(),
    shellKeys: Object.keys(window.forge?.shell ?? {}).sort(),
    projectKeys: Object.keys(window.forge?.project ?? {}).sort(),
    workKeys: Object.keys(window.forge?.work ?? {}).sort(),
    frozen: Object.isFrozen(window.forge),
  }));
  expect(result).toEqual({
    require: 'undefined',
    process: 'undefined',
    bridge: ['app', 'license', 'project', 'shell', 'update', 'work'],
    shellKeys: ['openExternal', 'rendererReady'],
    // BT-04.01.04–07
    projectKeys: [
      'backup',
      'chooseLocation',
      'chooseProject',
      'close',
      'create',
      'current',
      'defaultLocation',
      'forgetRecent',
      'importProject',
      'importedPath',
      'open',
      'recent',
      'rollbackUpgrade',
      'settings',
      'update',
    ],
    // Core pipeline: dataset, labels, training, export (no paths: pickers run in main)
    workKeys: [
      'call',
      'exportDataset',
      'importAnnotations',
      'importImages',
      'importVideo',
      'installAiOffline',
      'predict',
      'predictFrame',
      'predictVideo',
      'reportPdf',
      'reveal',
      'runWorkflowOnFolder',
    ],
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
  // BT-04.06.12 lets the app's own page use the camera (video only) for the live camera test; the
  // microphone, or camera and microphone together, stay refused.
  const devices = await page.evaluate(async () => {
    const ask = async (c: MediaStreamConstraints) => {
      try {
        const s = await navigator.mediaDevices.getUserMedia(c);
        s.getTracks().forEach((t) => {
          t.stop();
        });
        return 'granted';
      } catch (e) {
        return (e as Error).name;
      }
    };
    return { audio: await ask({ audio: true }), both: await ask({ audio: true, video: true }) };
  });
  expect(devices.audio).not.toBe('granted');
  expect(devices.both).not.toBe('granted');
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
    app = await launch(userData, server.configPath);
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
  app = await launch(userData, server.configPath);
  page = await mainWindow(app);
  const fallback = await content();
  expect(fallback.width).toBeGreaterThanOrEqual(800); // MIN_WINDOW (policy.ts); a small screen may hold it below the default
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
