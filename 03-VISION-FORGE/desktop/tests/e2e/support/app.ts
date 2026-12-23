/** Launching the built app for E2E tests (BT-04.01.01 / BT-04.01.02 / BT-04.01.04). */
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';

export const APP_DIR = path.resolve(__dirname, '..', '..', '..');
export const VERSION = (
  JSON.parse(readFileSync(path.join(APP_DIR, 'package.json'), 'utf8')) as { version: string }
).version;
export const SHOTS = path.join(APP_DIR, 'evidence', 'tmp');

export function newProfile(from?: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'bt-forge-e2e-'));
  if (from) cpSync(from, dir, { recursive: true });
  return dir;
}

export async function launch(
  userData: string,
  configPath: string,
  extraEnv: Record<string, string> = {},
  /** Extra Chromium switches, e.g. a fake camera fed from a synthetic video file. */
  extraArgs: string[] = [],
): Promise<ElectronApplication> {
  const env = {
    ...process.env,
    BT_FORGE_USER_DATA_DIR: userData,
    BT_FORGE_CONFIG: configPath,
    // New Projects go to a temporary folder, never the tester's Documents folder.
    BT_FORGE_PROJECTS_DIR: path.join(userData, 'projects'),
    ...extraEnv,
  } as Record<string, string>;
  delete env['VITE_DEV_SERVER_URL'];
  delete env['ELECTRON_RUN_AS_NODE'];
  delete env['BT_FORGE_ENGINE_PYTHON'];
  return electron.launch({ args: [APP_DIR, ...extraArgs], env, cwd: APP_DIR });
}

/** Waits for the main window with the splash closed and the licence check finished. */
export async function mainWindow(app: ElectronApplication): Promise<Page> {
  await expect
    .poll(async () => app.windows().some((w) => w.url().includes('/index.html')), { timeout: 20_000 })
    .toBe(true);
  const page = app.windows().find((w) => w.url().includes('/index.html'))!;
  await expect
    .poll(async () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), {
      timeout: 20_000,
    })
    .toBe(1);
  await expect(page.getByTestId('license-checking')).toHaveCount(0, { timeout: 60_000 });
  await page.waitForSelector('h1');
  return page;
}

/** Signs in on the activation screen and activates the first licence offered (or the trial). */
export async function activate(
  page: Page,
  email: string,
  password: string,
  how: 'licence' | 'trial' = 'licence',
): Promise<void> {
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน').fill(password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  if (how === 'trial') await page.getByRole('button', { name: /เริ่มทดลองใช้ Vision Forge Lite/ }).click();
  else await page.getByRole('button', { name: 'เปิดใช้งานบนเครื่องนี้' }).click();
  await expect(page.getByRole('navigation', { name: 'เมนูหลัก' })).toBeVisible({ timeout: 30_000 });
}
