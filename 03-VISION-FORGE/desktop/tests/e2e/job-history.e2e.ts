/**
 * B-09 job history, real app: an image import that finished and a training run cut off when the engine host died
 * (like a crash or power loss) are both listed in the Jobs panel after the app starts again. The cut-off run is
 * shown as not finished (BT-ENG-2208), never as completed, and nothing starts training again by itself.
 * Pictures are synthetic (sample data only); weights are the test copy, never the user's profile.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

const WEIGHT = 'mobilenet_v3_large-5c1a4163.pth';
const WEIGHTS_SRC = path.join(process.env['BT_TEST_WEIGHTS_DIR'] ?? '', WEIGHT);

let server: LicenseServer;
let profile: string;
let work: string;
const apps: ElectronApplication[] = [];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18107);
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
    'for i in range(40):',
    '    im = Image.new("RGB", (160, 120), (20, 30, 40)); d = ImageDraw.Draw(im)',
    '    x = 10 + (i % 6) * 18; d.rectangle([x, 30, x + 40, 80], fill=(230, 160, 40))',
    '    im.save(out / f"p{i}.png")',
  ].join('\n');
  const res = spawnSync(PYTHON, ['-c', script, path.join(work, 'pics')], { encoding: 'utf8' });
  expect(res.status, res.stderr).toBe(0);
});

test.afterAll(async () => {
  for (const a of apps.splice(0)) await a.close().catch(() => {});
  await server.stop();
  for (const d of [profile, work])
    if (d) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

/** python.exe processes of this test whose command line contains `needle` and `also`. */
function processes(needle: string, also: string): number {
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

/** Ends this test's engine host and its engine processes at once (no clean shutdown): a crash. */
function crashHost(projectDir: string): void {
  const ps = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { ($_.CommandLine -like '*bt_forge_host*' -and $_.CommandLine -like ('*' + $env:BT_P + '*')) -or ($_.CommandLine -like '*biotensor_engine*' -and $_.CommandLine -like ('*' + $env:BT_W + '*')) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }",
    ],
    { encoding: 'utf8', env: { ...process.env, BT_P: profile, BT_W: projectDir } },
  );
  expect(ps.status, ps.stderr).toBe(0);
}

async function start(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await launch(profile, server.configPath, {}, []);
  apps.push(app);
  return { app, page: await mainWindow(app) };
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

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: path.join(SHOTS, name) });
}

interface Listed {
  id: string;
  kind: string;
  status: string;
  project?: string;
  error?: { code: string } | null;
}

test('finished and cut-off jobs are listed again after a restart; nothing resumes by itself', async () => {
  test.setTimeout(900_000);
  let { app, page } = await start();
  await activate(page, 'sample1@example.com', server.password);
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('History ตัวอย่าง');
  await page.getByTestId('project-task-detection').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('History', { timeout: 30_000 });
  const projectDir = await page.evaluate(async () => {
    const res = await window.forge?.project.current();
    return res?.ok && res.value ? res.value.path : '';
  });
  expect(projectDir).not.toBe('');

  // 1. a finished job: image import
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
      shapes: [{ class_id: cls.id, kind: 'box', box: [10, 30, 60, 50] }],
    });

  // 2. a training run, cut off by the engine host dying while it runs
  await go(page, 'training');
  await expect(page.getByTestId('training-device')).toBeVisible({ timeout: 120_000 });
  await page.getByTestId('training-start').click();
  let trainId = '';
  await expect
    .poll(
      async () => {
        const { jobs } = await call<{ jobs: Listed[] }>(page, 'job.list', { active: true });
        trainId = jobs.find((j) => j.kind === 'train')?.id ?? '';
        return trainId;
      },
      { timeout: 120_000 },
    )
    .not.toBe('');
  // let the run really start (engine process up) before the crash
  await expect.poll(() => processes('biotensor_engine', projectDir), { timeout: 120_000 }).toBeGreaterThan(0);
  const before = JSON.parse(readFileSync(path.join(profile, 'jobs', 'history.json'), 'utf8')) as {
    jobs: Listed[];
  };
  expect(before.jobs.find((j) => j.id === trainId)?.status).toBe('running');
  crashHost(projectDir);
  await expect.poll(() => processes('biotensor_engine', projectDir), { timeout: 15_000 }).toBe(0);
  apps.splice(apps.indexOf(app), 1);
  await app.close().catch(() => {});

  // 3. the app starts again
  ({ app, page } = await start());
  await expect(page.getByTestId('home-create-project')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('status-jobs').click();
  const panel = page.getByTestId('jobs-panel');
  const items = panel.getByTestId('jobs-item');
  await expect(items.filter({ hasText: 'นำเข้า' }).first()).toHaveAttribute('data-status', 'completed');
  const train = items.filter({ hasText: 'Train' }).first();
  await expect(train).toHaveAttribute('data-status', 'failed');
  await expect(train).toContainText('โปรแกรมปิดระหว่างทำงาน');
  await expect(train).toContainText(path.basename(projectDir));
  await shot(page, 'job-history-after-restart.png');
  const { jobs } = await call<{ jobs: Listed[] }>(page, 'job.list', {});
  const ids = jobs.map((j) => j.id);
  expect(new Set(ids).size, 'no duplicates').toBe(ids.length);
  const cut = jobs.find((j) => j.id === trainId);
  expect(cut?.status).toBe('failed');
  expect(cut?.error?.code).toBe('BT-ENG-2208');
  expect(jobs.filter((j) => j.status === 'running')).toEqual([]);
  // nothing resumed: no training process for this Project a while after the start
  await page.waitForTimeout(5_000);
  expect(processes('biotensor_engine', projectDir)).toBe(0);
  await expect(page.getByTestId('status-jobs')).toContainText('ไม่มีงานที่กำลังทำ');

  // 4. one more restart: the same list, still no duplicates
  apps.splice(apps.indexOf(app), 1);
  await app.close();
  ({ page } = await start()); // closed by afterAll
  await expect(page.getByTestId('home-create-project')).toBeVisible({ timeout: 30_000 });
  const again = await call<{ jobs: Listed[] }>(page, 'job.list', {});
  expect(again.jobs.map((j) => j.id).sort()).toEqual([...ids].sort());
  expect(again.jobs.find((j) => j.id === trainId)?.error?.code).toBe('BT-ENG-2208');
});
