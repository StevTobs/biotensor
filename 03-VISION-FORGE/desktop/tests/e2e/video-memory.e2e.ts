/**
 * Video test memory, real app, bounded: a Segmentation model (shortest preset) is tested 6 times on a 40 s synthetic
 * AVI (120 frames each), alternating between two exports (switching models) and leaving / coming back to the page
 * (closing the player). Measured after every run: Electron processes (app.getAppMetrics), the engine host, GPU
 * memory (nvidia-smi, whole GPU) and the preview frame folders. Every engine process must be gone after its job,
 * at most 4 + 1 preview folders may stay, and memory must level off. Numbers are printed (VIDEOMEM ...).
 * Pictures and video are synthetic (sample data only).
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

// Test-only pretrained weights (engine/devtools/fetch_weights.py), never the user's profile.
const WEIGHT = 'mobilenet_v3_large-5c1a4163.pth';
const WEIGHTS_SRC = path.join(process.env['BT_TEST_WEIGHTS_DIR'] ?? '', WEIGHT);

let server: LicenseServer;
let profile: string;
let work: string;
let app: ElectronApplication | undefined;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  server = await startLicenseServer(18104);
  profile = newProfile();
  work = newProfile();
  expect(existsSync(WEIGHTS_SRC), 'BT_TEST_WEIGHTS_DIR with the test weights').toBe(true);
  mkdirSync(path.join(profile, 'weights'), { recursive: true });
  copyFileSync(WEIGHTS_SRC, path.join(profile, 'weights', WEIGHT));
  const script = [
    'import sys',
    'from pathlib import Path',
    'import cv2, numpy as np',
    'from PIL import Image, ImageDraw',
    'out = Path(sys.argv[1]); (out / "pics").mkdir(parents=True, exist_ok=True)',
    'for i in range(12):',
    '    im = Image.new("RGB", (160, 120), (20, 30, 40)); d = ImageDraw.Draw(im)',
    '    x = 10 + (i % 6) * 15; d.rectangle([x, 30, x + 50, 80], fill=(230, 160, 40))',
    '    im.save(out / "pics" / f"p{i}.png")',
    'vw = cv2.VideoWriter(str(out / "long.avi"), cv2.VideoWriter_fourcc(*"MJPG"), 10, (640, 480))',
    'for f in range(400):',
    '    fr = np.full((480, 640, 3), (45, 35, 25), np.uint8)',
    '    x = 40 + (f * 3) % 400; cv2.rectangle(fr, (x, 180), (x + 200, 380), (40, 160, 230), -1)',
    '    vw.write(fr)',
    'vw.release()',
  ].join('\n');
  const res = spawnSync(PYTHON, ['-c', script, work], { encoding: 'utf8' });
  expect(res.status, res.stderr).toBe(0);
  expect(existsSync(path.join(work, 'long.avi'))).toBe(true);
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server.stop();
  for (const d of [profile, work])
    if (d) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

function count(needle: string, also: string): number {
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

/** Largest working set (MB) of the engine host processes of this profile (launcher + interpreter). */
function hostMb(): number {
  const ps = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      "$p = @(Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like '*bt_forge_host*' -and $_.CommandLine -like ('*' + $env:BT_A + '*') }); if ($p.Count) { [int](($p | Measure-Object -Property WorkingSetSize -Maximum).Maximum / 1MB) } else { 0 }",
    ],
    { encoding: 'utf8', env: { ...process.env, BT_A: profile } },
  );
  return Number(ps.stdout.trim() || '0');
}

function gpuMb(): number | null {
  const r = spawnSync('nvidia-smi', ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], {
    encoding: 'utf8',
  });
  return r.status === 0 ? Number(r.stdout.trim().split('\n')[0]) : null;
}

async function electronMb(a: ElectronApplication): Promise<Record<string, number>> {
  return a.evaluate(({ app: electronApp }) => {
    const out: Record<string, number> = {};
    for (const m of electronApp.getAppMetrics())
      out[m.type] = (out[m.type] ?? 0) + Math.round(m.memory.workingSetSize / 1024);
    return out;
  });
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

test('video tests keep memory bounded across runs, model switches and closing the player', async () => {
  test.setTimeout(2_400_000);
  app = await launch(profile, server.configPath);
  const page = await mainWindow(app);
  await activate(page, 'sample1@example.com', server.password);
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('Video memory ตัวอย่าง');
  await page.getByTestId('project-task-instance-segmentation').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('Video memory', { timeout: 30_000 });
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
  const list = await call<{ items: { id: number }[] }>(page, 'dataset.list', {
    offset: 0,
    limit: 100,
    filter: 'all',
  });
  for (const it of list.items)
    await call(page, 'annotation.saveShapes', {
      image_id: it.id,
      shapes: [
        {
          class_id: cls.id,
          kind: 'polygon',
          points: [
            [10, 30],
            [140, 30],
            [140, 80],
            [10, 80],
          ],
        },
      ],
    });
  await go(page, 'training');
  await expect(page.getByTestId('training-device')).toBeVisible({ timeout: 120_000 });
  await page.getByRole('radiogroup', { name: 'ความยาวการ Train' }).getByText('เร็ว', { exact: true }).click();
  await page.getByTestId('training-start').click();
  await expect(page.getByTestId('training-see-results')).toBeVisible({ timeout: 1_500_000 });
  await go(page, 'export');
  for (let n = 1; n <= 2; n++) {
    await page.getByTestId('export-run').first().click();
    await expect(page.getByTestId('export-list').locator('li')).toHaveCount(n, { timeout: 300_000 });
  }
  await app.evaluate(
    ({ dialog }, f) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
    },
    path.join(work, 'long.avi'),
  );

  const samples: Record<string, unknown>[] = [];
  const base = { electron: await electronMb(app), host: hostMb(), gpu: gpuMb() };
  console.log('VIDEOMEM before', JSON.stringify(base));
  for (let i = 0; i < 6; i++) {
    const item = page
      .getByTestId('export-list')
      .locator('li')
      .nth(i % 2); // switch models every run
    const panel = item.getByTestId('export-video');
    await panel.locator('select').first().selectOption('120');
    await panel.getByTestId('export-video-span').selectOption('0'); // whole video
    const t0 = Date.now();
    await panel.getByTestId('export-video-run').click();
    await expect(item.getByTestId('export-video-frames')).toBeVisible({ timeout: 600_000 });
    const runMs = Date.now() - t0;
    await page.waitForTimeout(2000); // playing
    // the engine process of the job is gone once it finished
    await expect.poll(() => count('biotensor_engine', projectDir), { timeout: 15_000 }).toBe(0);
    const previews = readdirSync(path.join(projectDir, 'cache', 'preview')).length;
    expect(previews, 'newest preview folders only').toBeLessThanOrEqual(5);
    if (i % 2 === 1) {
      await go(page, 'dataset'); // close the player, then come back
      await expect(page.getByTestId('export-view')).toHaveCount(0);
      await go(page, 'export');
      await expect(page.getByTestId('export-list').locator('li')).toHaveCount(2, { timeout: 30_000 });
    }
    await page.waitForTimeout(1500);
    const s = { run: i + 1, runMs, previews, electron: await electronMb(app), host: hostMb(), gpu: gpuMb() };
    samples.push(s);
    console.log('VIDEOMEM', JSON.stringify(s));
  }
  await page.screenshot({ path: path.join(SHOTS, 'video-memory-last.png') });
  // levels off: from run 2 to run 6 the renderer and the host grow by less than these (MB)
  const at = (k: number) => samples[k] as { electron: Record<string, number>; host: number };
  const tabGrowth = (at(5).electron['Tab'] ?? 0) - (at(1).electron['Tab'] ?? 0);
  const hostGrowth = at(5).host - at(1).host;
  console.log('VIDEOMEM growth run2->run6 MB', JSON.stringify({ renderer: tabGrowth, host: hostGrowth }));
  expect(tabGrowth, 'renderer memory levels off').toBeLessThan(250);
  expect(hostGrowth, 'engine host memory levels off').toBeLessThan(300);
});
