/**
 * BT-04.01.02 Login / Activation end to end: built Electron app + real engine host (Python, BT-03 SDK)
 * + real BT-03 License Server on loopback. Synthetic accounts only (sample*@example.com, user-*@example.com).
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { startLicenseServer, type LicenseServer } from './support/license-server';

/** Lite trial length set by the License Server catalog (owner 2026-12-13: 7 days, was 90). */
const TRIAL_DAYS = (
  JSON.parse(
    readFileSync(
      path.resolve(
        __dirname,
        '../../../../02-LICENSE-MANAGER/server/src/bt_license_server/catalog/entitlements.v1.json',
      ),
      'utf8',
    ),
  ) as { products: Record<string, { editions: Record<string, { trial_days?: number }> }> }
).products['vision-forge']?.editions['lite']?.trial_days;

let server: LicenseServer;
const profiles: string[] = [];
let app: ElectronApplication | null = null;

function profile(): string {
  const p = newProfile();
  profiles.push(p);
  return p;
}

async function open(userData: string, config = server.configPath): Promise<Page> {
  app = await launch(userData, config);
  return mainWindow(app);
}

async function close(): Promise<void> {
  await app?.close().catch(() => {});
  app = null;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startLicenseServer(18090);
});

test.afterEach(async () => {
  await close();
});

test.afterAll(async () => {
  await server.stop();
  for (const p of profiles) rmSync(p, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

test('a build without a pinned key says so and cannot sign in', async () => {
  // A config with no public key (never contacts any server).
  const noKey = path.join(server.dir, 'forge.config.nokey.json');
  writeFileSync(
    noKey,
    JSON.stringify({
      environment: 'e2e',
      license: { base_url: 'https://www.biotensor.tech/api/license', pinned_keys: {} },
    }),
  );
  const page = await open(profile(), noKey);
  await expect(page.getByTestId('activation-screen')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('ยังไม่ได้ตั้งค่าการตรวจสอบสิทธิ์');
  await expect(page.getByLabel('อีเมล')).toHaveCount(0); // this answer came from the engine host
});

test('first start asks to sign in; a wrong password is explained', async () => {
  const page = await open(profile());
  await expect(page.getByTestId('activation-screen')).toHaveAttribute('data-state', 'not_activated');
  await page.getByLabel('อีเมล').fill('sample1@example.com');
  await page.getByLabel('รหัสผ่าน').fill('not-the-password');
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await expect(page.getByTestId('activation-error')).toContainText('อีเมลหรือรหัสผ่านไม่ถูกต้อง');
  await expect(page.getByLabel('รหัสผ่าน')).toHaveValue('');
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.02-sign-in.png') });
});

test('activate a Professional licence, keep it after restart and while the server is down, then move device', async () => {
  const userData = profile();
  let page = await open(userData);
  await page.getByLabel('อีเมล').fill('sample1@example.com');
  await page.getByLabel('รหัสผ่าน').fill(server.password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await expect(page.getByRole('radio', { name: /Vision Forge Professional/ })).toBeChecked();
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.02-choose-licence.png') });
  await page.getByRole('button', { name: 'เปิดใช้งานบนเครื่องนี้' }).click();
  await expect(page.getByRole('navigation', { name: 'เมนูหลัก' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('status-license')).toHaveText(/Professional · ใช้งานได้/);

  await page.getByRole('link', { name: 'ตั้งค่า', exact: true }).click();
  await expect(page.getByTestId('license-panel-nodes')).toHaveText('ไม่จำกัด');
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.02-licence-panel.png') });

  // Restart: the activation is kept on this computer (service restart / data persistence).
  await close();
  page = await open(userData);
  await expect(page.getByRole('navigation', { name: 'เมนูหลัก' })).toBeVisible();

  // Server unreachable: the signed lease keeps the app usable offline.
  await close();
  await server.pause();
  try {
    page = await open(userData);
    await expect(page.getByRole('navigation', { name: 'เมนูหลัก' })).toBeVisible();
    await expect(page.getByTestId('status-license')).toHaveText(/ใช้งานได้/);
    // Moving the device needs the server: nothing changes while it is down.
    await page.getByRole('link', { name: 'ตั้งค่า', exact: true }).click();
    await page.getByRole('button', { name: /ย้ายเครื่อง/ }).click();
    await page.getByRole('button', { name: 'ยืนยันย้ายเครื่อง' }).click();
    await expect(page.getByText(/เชื่อมต่อ License Server ไม่ได้/)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('license-panel')).toBeVisible();
  } finally {
    await server.start();
  }

  // Device transfer with the server back: the seat is freed and the app returns to sign in.
  await page.getByRole('button', { name: /ย้ายเครื่อง/ }).click();
  await page.getByRole('button', { name: 'ยืนยันย้ายเครื่อง' }).click();
  await expect(page.getByTestId('activation-screen')).toBeVisible({ timeout: 30_000 });
});

test('Lite trial: 2 AI nodes allowed, a third is refused by the licence', async () => {
  const email = await server.newAccount();
  const page = await open(profile());
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน').fill(server.password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await expect(page.getByTestId('no-licenses')).toBeVisible();
  await page.getByRole('button', { name: /เริ่มทดลองใช้ Vision Forge Lite/ }).click();
  await expect(page.getByRole('navigation', { name: 'เมนูหลัก' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('status-license')).toHaveText(/Lite · ใช้งานได้/);
  // Home Dashboard (BT-04.01.03) reflects the Lite lease
  await expect(page.getByTestId('home-workflow-nodes')).toContainText('สูงสุด 2 AI Node');
  await expect(
    page.getByTestId('home-dashboard').locator('[data-key="forge.export.tensorrt"]'),
  ).toHaveAttribute('data-included', 'false');
  expect(TRIAL_DAYS).toBeGreaterThan(0);
  await expect(page.getByTestId('home-license-expiry')).toContainText(`(อีก ${String(TRIAL_DAYS)} วัน)`);
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.03-home-lite.png'), fullPage: true });

  // The Workflow editor is BT-04.07; the licence check it will call is already reachable through the bridge.
  const results = await page.evaluate(async () => {
    const two = [{ kind: 'input' }, { kind: 'detect' }, { kind: 'classify' }, { kind: 'output' }];
    const ok = await window.forge!.license.checkWorkflow(two);
    const tooMany = await window.forge!.license.checkWorkflow([...two, { kind: 'segment' }]);
    return { ok, tooMany };
  });
  expect(results.ok).toEqual({ ok: true, value: { ok: true, used: 2, allowed: 2 } });
  expect(results.tooMany).toMatchObject({ ok: false, error: { code: 'BT-ENG-1003', used: 3, allowed: 2 } });

  await page.getByRole('link', { name: 'ตั้งค่า', exact: true }).click();
  await expect(page.getByTestId('license-panel-nodes')).toHaveText('สูงสุด 2 ตัว');
});

test('an expired licence cannot be activated', async () => {
  const page = await open(profile());
  await page.getByLabel('อีเมล').fill('sample4@example.com');
  await page.getByLabel('รหัสผ่าน').fill(server.password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  const option = page.getByRole('radio', { name: /Vision Forge Professional/ });
  await expect(option).toBeVisible();
  await expect(option).toBeDisabled();
});

test('the renderer cannot reach other engine methods or send extra data', async () => {
  const userData = profile();
  const page = await open(userData);
  await activate(page, 'sample2@example.com', server.password);
  const keys = await page.evaluate(() => Object.keys(window.forge!.license).sort());
  expect(keys).toEqual([
    'activate',
    'checkUpdate',
    'checkWorkflow',
    'deactivate',
    'installDownloadedUpdate',
    'licenses',
    'refresh',
    'signIn',
    'signOut',
    'startTrial',
    'status',
  ]);
  const refused = await page.evaluate(async () =>
    // a malformed licence id never reaches the engine
    window.forge!.license.activate('../../etc/passwd'),
  );
  expect(refused).toMatchObject({ ok: false, error: { code: 'BT-ENG-0400' } });
});
