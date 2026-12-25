/**
 * B-18 in the real app: a damaged license.dat (cut short) is explained on the activation screen; signing in and
 * activating again replaces it, and the app opens again after a restart. Before B-18 activation failed with
 * "licence data is damaged" and the user could not get back in. Synthetic license server and sample accounts only.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { startLicenseServer, type LicenseServer } from './support/license-server';

let server: LicenseServer;
let profile: string;

test.beforeAll(async () => {
  server = await startLicenseServer(18106);
  profile = newProfile();
});

test.afterAll(async () => {
  await server.stop();
  if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

test('a damaged licence file is explained and a new activation replaces it', async () => {
  test.setTimeout(240_000);
  const file = path.join(profile, 'license', 'license.dat');
  // 1. activate normally (sample organisation, 2 seats)
  let app = await launch(profile, server.configPath);
  let page = await mainWindow(app);
  await activate(page, 'sample2@example.com', server.password);
  await app.close();
  expect(existsSync(file)).toBe(true);

  // 2. the file is cut short (e.g. power lost while a backup tool copied it back)
  const good = readFileSync(file);
  writeFileSync(file, good.subarray(0, Math.floor(good.length / 2)));
  const damaged = readFileSync(file);

  app = await launch(profile, server.configPath);
  page = await mainWindow(app);
  await expect(page.getByText('อ่านไฟล์สิทธิ์ใช้งานบนเครื่องนี้ไม่ได้')).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: path.join(SHOTS, 'b18-unreadable.png') });
  expect(readFileSync(file).equals(damaged)).toBe(true); // nothing rewrote it on its own

  // 3. sign in and activate again: the app opens, the file is replaced, a non-secret note is kept
  await activate(page, 'sample2@example.com', server.password);
  await expect(page.getByTestId('home-create-project')).toBeVisible({ timeout: 30_000 });
  expect(readFileSync(file).equals(damaged)).toBe(false);
  const note = readFileSync(`${file}.damaged.json`, 'utf8');
  expect(note).toContain(String(damaged.length));
  expect(note).not.toContain('PRIVATE KEY');
  await page.screenshot({ path: path.join(SHOTS, 'b18-reactivated.png') });
  await app.close();

  // 4. restart: still activated
  app = await launch(profile, server.configPath);
  page = await mainWindow(app);
  await expect(page.getByTestId('home-create-project')).toBeVisible({ timeout: 30_000 });
  await app.close();
});
