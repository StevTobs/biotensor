/**
 * BT-04.02 Hardware check end to end: the real app detects this computer, runs the benchmark with the real AI engine
 * (random pictures only) and saves the compatibility report through the save dialog.
 * The benchmark part is skipped when the AI engine venv is not installed on this machine.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { APP_DIR, SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { startLicenseServer, type LicenseServer } from './support/license-server';

const ENGINE_READY = existsSync(path.resolve(APP_DIR, '..', 'engine', '.venv', 'Scripts', 'python.exe'));

let server: LicenseServer;
let profile: string;
let app: ElectronApplication | undefined;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18097);
  profile = newProfile();
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server.stop();
  if (profile) rmSync(profile, { recursive: true, force: true });
});

test('hardware page shows this computer, benchmarks it and saves the report', async () => {
  test.setTimeout(300_000);
  app = await launch(profile, server.configPath);
  const page = await mainWindow(app);
  await activate(page, 'sample1@example.com', server.password);
  await page.evaluate(() => {
    window.location.hash = '#/hardware';
  });
  await expect(page.getByTestId('hw-cpu')).not.toHaveText(/CPU\s*—/, { timeout: 60_000 });
  await expect(page.getByTestId('hw-ram')).toContainText('GB');
  await expect(page.getByTestId('hw-rec-batch')).toHaveText(/^\d+$/);

  if (ENGINE_READY) {
    await expect(page.getByTestId('hw-bench-run')).toBeEnabled({ timeout: 60_000 });
    await page.getByTestId('hw-bench-run').click();
    await expect(page.getByTestId('hw-bench-result')).toBeVisible({ timeout: 180_000 });
    await expect(page.getByTestId('hw-bench-fps')).toContainText('224px');
    await page.getByRole('button', { name: 'ประมาณเวลา' }).click();
    await expect(page.getByTestId('hw-est-result')).toBeVisible();
  }

  const report = path.join(profile, 'hardware-report.txt');
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  }, report);
  await page.getByTestId('hw-save').click();
  await expect(page.getByText('บันทึกแล้ว')).toBeVisible();
  const text = readFileSync(report, 'utf8');
  expect(text).toContain('Hardware Compatibility Report');
  expect(text).toContain('Recommended batch size');
  if (ENGINE_READY) expect(text).toContain('images/s');
  await page.screenshot({ path: path.join(SHOTS, 'hardware.png'), fullPage: true });
});
