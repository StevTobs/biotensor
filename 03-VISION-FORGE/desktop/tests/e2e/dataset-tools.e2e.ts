/**
 * BT-04.03 Dataset tools end to end: real app, engine host and Project. A sample video made in the test is imported
 * as frames, the quality check runs, a version is frozen (split by session) and exported to a folder.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { APP_DIR, SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { startLicenseServer, type LicenseServer } from './support/license-server';

const HOST_PY = path.resolve(APP_DIR, '..', 'host', '.venv', 'Scripts', 'python.exe');

let server: LicenseServer;
let profile: string;
let work: string;
let app: ElectronApplication | undefined;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18098);
  profile = newProfile();
  work = newProfile();
  const script = [
    'import sys, cv2, numpy as np',
    'w = cv2.VideoWriter(sys.argv[1], cv2.VideoWriter_fourcc(*"MJPG"), 10, (96, 64))',
    'for i in range(40):',
    '    img = np.zeros((64, 96, 3), dtype=np.uint8); img[:, : 2 * i + 2] = (40 + 4 * i, 200 - 4 * i, 90)',
    '    w.write(img)',
    'w.release()',
  ].join('\n');
  const res = spawnSync(HOST_PY, ['-c', script, path.join(work, 'clip.avi')], { encoding: 'utf8' });
  expect(res.status, res.stderr).toBe(0);
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server.stop();
  for (const dir of [profile, work]) if (dir) rmSync(dir, { recursive: true, force: true });
});

test('video frames, quality check, frozen version and dataset export in the real app', async () => {
  test.setTimeout(300_000);
  app = await launch(profile, server.configPath);
  const page = await mainWindow(app);
  await activate(page, 'sample1@example.com', server.password);
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('Video ตัวอย่าง');
  await page.getByTestId('project-task-classification').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('Video ตัวอย่าง', { timeout: 30_000 });
  await page.evaluate(() => {
    window.location.hash = '#/dataset';
  });

  await app.evaluate(
    ({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    },
    path.join(work, 'clip.avi'),
  );
  await page.getByTestId('tools-import-video').click();
  await expect(page.getByTestId('tools-note')).toContainText('นำเข้าเสร็จแล้ว', { timeout: 60_000 });
  await expect(page.getByTestId('dataset-summary')).toContainText('4', { timeout: 30_000 });

  await page.getByTestId('tools-quality').click();
  await expect(page.getByTestId('tools-quality-result')).toBeVisible({ timeout: 60_000 });

  // two classes so a version can be frozen
  for (const [name, key] of [
    ['a', '1'],
    ['b', '2'],
  ] as const) {
    await page.getByTestId('dataset-new-class').fill(name);
    await page.getByTestId('dataset-add-class').click();
    await page.getByRole('button', { name: /ยังไม่ติดป้าย/ }).click();
    await page.getByTestId('dataset-tile').first().click();
    if (name === 'a') await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press(key);
  }
  await page.getByTestId('tools-version-name').fill('v1 ตัวอย่าง');
  await page.getByTestId('tools-freeze').click();
  // Freezing copies the dataset into a version: slower than 5 s on CI runners, and once took over 30 s
  // (main CI run 50053973397); 90 s stays well inside the test's 300 s budget.
  await expect(page.getByTestId('tools-versions')).toContainText('v1 ตัวอย่าง', { timeout: 90_000 });

  const out = path.join(work, 'out');
  mkdirSync(out, { recursive: true });
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, out);
  await page.getByTestId('tools-export-current').click();
  await expect(page.getByTestId('tools-note')).toContainText('Export Dataset เสร็จแล้ว', { timeout: 60_000 });
  const exported = readdirSync(out);
  expect(exported).toHaveLength(1);
  const folder = path.join(out, exported[0]!);
  expect(existsSync(path.join(folder, 'labels.csv'))).toBe(true);
  expect(readFileSync(path.join(folder, 'dataset.json'), 'utf8')).toContain('biotensor-imagefolder');
  await page.screenshot({ path: path.join(SHOTS, 'dataset-tools.png'), fullPage: true });
});
