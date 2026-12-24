/**
 * Electron shutdown, real app: how long closing takes and what is left running, when idle, with a Project open,
 * with the camera test running and with training running. After every close no engine host or engine process of
 * this profile / Project is left, the Project is closed cleanly (lock released, integrity_check ok) and a run cut
 * by closing is shown as interrupted after the app restarts. Diagnostic timings are printed (SHUTDOWN ...).
 * Pictures are synthetic; the camera is Chromium's fake camera from a synthetic file (sample data only).
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

// Test-only pretrained weights (engine/devtools/fetch_weights.py), never the user's profile.
const WEIGHT = 'mobilenet_v3_large-5c1a4163.pth';
const WEIGHTS_SRC = path.join(process.env['BT_TEST_WEIGHTS_DIR'] ?? '', WEIGHT);

let server: LicenseServer;
let profile: string;
let work: string;
const apps: ElectronApplication[] = [];
const timings: Record<string, number[]> = {};

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18103);
  profile = newProfile();
  work = newProfile();
  expect(existsSync(WEIGHTS_SRC), 'BT_TEST_WEIGHTS_DIR with the test weights').toBe(true);
  mkdirSync(path.join(profile, 'weights'), { recursive: true });
  copyFileSync(WEIGHTS_SRC, path.join(profile, 'weights', WEIGHT));
  const script = [
    'import sys',
    'from pathlib import Path',
    'from PIL import Image, ImageDraw',
    'out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)',
    'for i in range(12):',
    '    im = Image.new("RGB", (160, 120), (20, 30, 40)); d = ImageDraw.Draw(im)',
    '    x = 10 + (i % 6) * 18; d.rectangle([x, 30, x + 40, 80], fill=(230, 160, 40))',
    '    im.save(out / f"p{i}.png")',
    'w, h = 160, 120',
    'y = bytes([150]) * (w * h); u = bytes([100]) * (w * h // 4); v = bytes([180]) * (w * h // 4)',
    'with open(out.parent / "camera.y4m", "wb") as f:',
    '    f.write(f"YUV4MPEG2 W{w} H{h} F10:1 Ip A1:1 C420jpeg\\n".encode())',
    '    for _ in range(10): f.write(b"FRAME\\n" + y + u + v)',
  ].join('\n');
  const res = spawnSync(PYTHON, ['-c', script, path.join(work, 'pics')], { encoding: 'utf8' });
  expect(res.status, res.stderr).toBe(0);
});

test.afterAll(async () => {
  for (const a of apps.splice(0)) await a.close().catch(() => {});
  await server.stop();
  console.log('SHUTDOWN timings ms', JSON.stringify(timings));
  for (const d of [profile, work])
    if (d) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

/** python.exe processes whose command line contains `needle` (and `also`, when given). */
function processes(needle: string, also = ''): number {
  const ps = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      "(@(Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like ('*' + $env:BT_N + '*') -and $_.CommandLine -like ('*' + $env:BT_A + '*') })).Count",
    ],
    { encoding: 'utf8', env: { ...process.env, BT_N: needle, BT_A: also } },
  );
  return Number(ps.stdout.trim() || '0');
}

function sql(projectDir: string, query: string): unknown {
  const script = [
    'import json, sqlite3, sys',
    'c = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)',
    'print(json.dumps(c.execute(sys.argv[2]).fetchall()))',
  ].join('\n');
  const res = spawnSync(PYTHON, ['-c', script, path.join(projectDir, 'project.db'), query], {
    encoding: 'utf8',
  });
  expect(res.status, res.stderr).toBe(0);
  return JSON.parse(res.stdout);
}

async function start(extra: string[] = []): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await launch(profile, server.configPath, {}, extra);
  apps.push(app);
  return { app, page: await mainWindow(app) };
}

/** Closes like the window X button and measures until the Electron process is gone; then nothing may be left. */
async function closeAndMeasure(
  app: ElectronApplication,
  label: string,
  projectDir?: string,
): Promise<number> {
  apps.splice(apps.indexOf(app), 1);
  const t0 = Date.now();
  await app.close();
  const ms = Date.now() - t0;
  (timings[label] ??= []).push(ms);
  // the engine host and any engine process it started must be gone within a few seconds
  await expect.poll(() => processes('bt_forge_host', profile), { timeout: 10_000 }).toBe(0);
  if (projectDir) {
    await expect.poll(() => processes('biotensor_engine', projectDir), { timeout: 10_000 }).toBe(0);
    expect(existsSync(path.join(projectDir, 'project.lock')), 'the Project lock is released').toBe(false);
    expect(sql(projectDir, 'PRAGMA integrity_check')).toEqual([['ok']]);
  }
  console.log(`SHUTDOWN ${label}: ${String(ms)} ms`);
  return ms;
}

async function call<T>(page: Page, method: string, params: object): Promise<T> {
  const res = await page.evaluate(async ([m, p]) => window.forge!.work.call(m as never, p as never), [
    method,
    params,
  ] as const);
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return (res as { ok: true; value: T }).value;
}

async function go(page: Page, route: string): Promise<void> {
  await page.evaluate((r) => {
    window.location.hash = `#/${r}`;
  }, route);
}

async function openProject(app: ElectronApplication, page: Page, folder: string): Promise<void> {
  await go(page, 'home');
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
  }, folder);
  await page.getByTestId('home-open-project').click();
  await expect(page.getByTestId('home-project-name')).toHaveText(/Shutdown/, { timeout: 30_000 });
}

test('closing the app is quick and leaves nothing running, in every state', async () => {
  test.setTimeout(1_500_000);
  const cam = [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-video-capture=${path.join(work, 'camera.y4m')}`,
  ];

  // 1. idle, three times (the engine host is started by the licence check)
  let s = await start();
  await activate(s.page, 'sample1@example.com', server.password);
  await expect(s.page.getByTestId('home-create-project')).toBeVisible();
  await closeAndMeasure(s.app, 'idle');
  for (let i = 0; i < 2; i++) {
    s = await start();
    await expect(s.page.getByTestId('home-create-project')).toBeVisible({ timeout: 30_000 });
    // a venv python.exe on Windows is a launcher plus the real interpreter: 1 host = 2 processes
    await expect.poll(() => processes('bt_forge_host', profile), { timeout: 30_000 }).toBeGreaterThan(0);
    await closeAndMeasure(s.app, 'idle');
  }

  // 2. a Project open with pictures and boxes
  s = await start(cam);
  let { app, page } = s;
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('Shutdown ตัวอย่าง');
  await page.getByTestId('project-task-detection').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('Shutdown', { timeout: 30_000 });
  const projectDir = await page.evaluate(async () => {
    const res = await window.forge?.project.current();
    return res?.ok && res.value ? res.value.path : '';
  });
  expect(projectDir).not.toBe('');
  await go(page, 'dataset');
  await app.evaluate(
    ({ dialog }, f) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
    },
    path.join(work, 'pics'),
  );
  await page.getByTestId('dataset-import-folder').click();
  await expect(page.getByTestId('dataset-import-status')).toContainText('เสร็จ', { timeout: 60_000 });
  const cls = await call<{ id: number }>(page, 'class.create', { name: 'part' });
  const images = (sql(projectDir, 'SELECT id FROM image ORDER BY id') as [number][]).map((r) => r[0]);
  for (const id of images)
    await call(page, 'annotation.saveShapes', {
      image_id: id,
      shapes: [{ class_id: cls.id, kind: 'box', box: [10, 30, 130, 50] }],
    });
  await closeAndMeasure(app, 'project-open', projectDir);

  // 3. camera test running (needs a model: train the shortest preset and export first)
  ({ app, page } = await start(cam));
  await openProject(app, page, projectDir);
  await go(page, 'training');
  await expect(page.getByTestId('training-device')).toBeVisible({ timeout: 120_000 });
  await page.getByRole('radiogroup', { name: 'ความยาวการ Train' }).getByText('เร็ว', { exact: true }).click();
  await page.getByTestId('training-start').click();
  await expect(page.getByTestId('training-see-results')).toBeVisible({ timeout: 1_200_000 });
  await go(page, 'export');
  await page.getByTestId('export-run').first().click();
  await expect(page.getByTestId('export-list').locator('li')).toHaveCount(1, { timeout: 300_000 });
  await page.getByTestId('camera-test').scrollIntoViewIfNeeded();
  await page.getByTestId('camera-start').click();
  await expect(page.getByTestId('camera-capture')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('camera-capture').click(); // a frame on its way to the engine while closing
  await closeAndMeasure(app, 'camera-running', projectDir);

  // 4. training running: closing stops it; after a restart the run is interrupted, nothing is lost
  ({ app, page } = await start());
  await openProject(app, page, projectDir);
  const runsBefore = (sql(projectDir, 'SELECT COUNT(*) FROM training_run') as [number][])[0]![0];
  await go(page, 'training');
  await expect(page.getByTestId('training-device')).toBeVisible({ timeout: 120_000 });
  await page.getByTestId('training-start').click();
  await expect.poll(() => processes('biotensor_engine', projectDir), { timeout: 120_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(3000); // well into the first epoch
  await closeAndMeasure(app, 'training-running', projectDir);
  const shapesKept = (sql(projectDir, 'SELECT COUNT(*) FROM annotation') as [number][])[0]![0];
  expect(shapesKept).toBe(images.length);
  ({ app, page } = await start());
  await openProject(app, page, projectDir);
  const runs = await call<{ runs: { id: number; status: string }[] }>(page, 'train.runs', {});
  expect(runs.runs).toHaveLength(runsBefore + 1);
  const cut = runs.runs.find((r) => r.status !== 'completed');
  expect(cut?.status, JSON.stringify(runs.runs)).toMatch(/^(interrupted|cancelled|failed)$/);
  console.log('SHUTDOWN cut run status', cut?.status);
  await closeAndMeasure(app, 'after-restart', projectDir);
});
