/**
 * B-03 real app: Detection Project → Train → Export → "Create Vision Runtime package (ONNX FP32)" on the Export
 * page → the .btpkg next to the export is opened by Vision Runtime (its source, unchanged) and gives the same
 * detections as Forge's own test on the native export. Pictures are synthetic (sample data only); weights are the
 * test copy; the package is unsigned and stays in the test profile.
 *
 * The shared package library (biotensor_package) ships as a wheel in the installer; in this developer build it comes
 * from the 07-SHARED source through PYTHONPATH.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { APP_DIR, SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

const WEIGHT = 'mobilenet_v3_large-5c1a4163.pth';
const WEIGHTS_SRC = path.join(process.env['BT_TEST_WEIGHTS_DIR'] ?? '', WEIGHT);

/** The workspace root: the first folder above the app that holds Vision Runtime and 07-SHARED. */
function workspace(): string {
  let dir = APP_DIR;
  for (let i = 0; i < 8; i++) {
    if (existsSync(path.join(dir, '04-VISION-RUNTIME')) && existsSync(path.join(dir, '07-SHARED')))
      return dir;
    dir = path.dirname(dir);
  }
  throw new Error('workspace with 04-VISION-RUNTIME and 07-SHARED not found above the app');
}
const ROOT = workspace();
const SHARED_SRC = path.join(ROOT, '07-SHARED', 'shared-sdk', 'btpkg', 'src');
const RUNTIME_PY = path.join(ROOT, '04-VISION-RUNTIME', 'runtime', '.venv', 'Scripts', 'python.exe');
const RUNTIME_SRC = path.join(ROOT, '04-VISION-RUNTIME', 'runtime', 'src');
const ENGINE_DIR = path.resolve(APP_DIR, '..', 'engine');
const ENGINE_PY = path.join(ENGINE_DIR, '.venv', 'Scripts', 'python.exe');
const COMPARE = path.resolve(APP_DIR, '..', 'host', 'tests', 'runtime_compare_b03.py');

let server: LicenseServer;
let profile: string;
let work: string;
let app: ElectronApplication | undefined;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18108);
  profile = newProfile();
  work = newProfile();
  for (const f of [WEIGHTS_SRC, RUNTIME_PY, ENGINE_PY, COMPARE, SHARED_SRC])
    expect(existsSync(f), `needed for this test: ${f}`).toBe(true);
  mkdirSync(path.join(profile, 'weights'), { recursive: true });
  copyFileSync(WEIGHTS_SRC, path.join(profile, 'weights', WEIGHT));
  const script = [
    'import sys',
    'from pathlib import Path',
    'from PIL import Image, ImageDraw',
    'out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)',
    'for i in range(24):',
    '    im = Image.new("RGB", (160, 120), (20, 30, 40)); d = ImageDraw.Draw(im)',
    '    x = 10 + (i % 6) * 18; d.rectangle([x, 30, x + 40, 80], fill=(230, 160, 40))',
    '    im.save(out / f"p{i}.png")',
  ].join('\n');
  const res = spawnSync(PYTHON, ['-c', script, path.join(work, 'pics')], { encoding: 'utf8' });
  expect(res.status, res.stderr).toBe(0);
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server.stop();
  for (const d of [profile, work])
    if (d) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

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

test('Export page makes a Vision Runtime package that the Runtime opens with the same results', async () => {
  test.setTimeout(1_500_000);
  app = await launch(profile, server.configPath, { PYTHONPATH: SHARED_SRC });
  const page = await mainWindow(app);
  await activate(page, 'sample1@example.com', server.password);
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('Package ตัวอย่าง');
  await page.getByTestId('project-task-detection').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('Package', { timeout: 30_000 });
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
  const listed = await call<{ items: { id: number }[] }>(page, 'dataset.list', {
    offset: 0,
    limit: 100,
    filter: 'all',
  });
  for (const im of listed.items)
    await call(page, 'annotation.saveShapes', {
      image_id: im.id,
      shapes: [{ class_id: cls.id, kind: 'box', box: [10, 30, 60, 50] }],
    });

  await go(page, 'training');
  await expect(page.getByTestId('training-device')).toBeVisible({ timeout: 120_000 });
  await page.getByRole('radiogroup', { name: 'ความยาวการ Train' }).getByText('เร็ว', { exact: true }).click();
  await page.getByTestId('training-start').click();
  await expect(page.getByTestId('training-see-results')).toBeVisible({ timeout: 1_200_000 });

  await go(page, 'export');
  await page.getByTestId('export-run').first().click();
  await expect(page.getByTestId('export-list').locator('li')).toHaveCount(1, { timeout: 300_000 });
  await page.getByTestId('export-package-start').click();
  const status = page.getByTestId('export-package-status');
  await expect(status).toContainText('สร้างแล้ว', { timeout: 900_000 });
  await expect(status).toContainText('Vision Runtime');
  await expect(page.getByTestId('export-package-error')).toHaveCount(0);
  await page.getByTestId('export-package').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, 'b03-package-created.png') });

  // the .btpkg sits next to the native export, and nothing half-made is left
  const exportsDir = path.join(projectDir, 'exports');
  const name = readdirSync(exportsDir).find((d) => statSync(path.join(exportsDir, d)).isDirectory())!;
  const pkg = path.join(exportsDir, name, `${name}-onnx-fp32.btpkg`);
  expect(existsSync(pkg), pkg).toBe(true);
  expect(readdirSync(exportsDir).filter((f) => f.startsWith('.'))).toEqual([]);

  // Vision Runtime opens it and gives the same detections as Forge's test on the native export
  const pictures = readdirSync(path.join(work, 'pics'))
    .slice(0, 6)
    .map((f) => path.join(work, 'pics', f));
  const cmp = spawnSync(
    RUNTIME_PY,
    [COMPARE, pkg, path.join(exportsDir, name), ENGINE_PY, ENGINE_DIR, '0.01', ...pictures],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PYTHONPATH: [RUNTIME_SRC, SHARED_SRC].join(path.delimiter),
        PYTHONUTF8: '1',
      },
      timeout: 600_000,
    },
  );
  const line = cmp.stdout
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .pop();
  expect(line, cmp.stdout.slice(-500) + cmp.stderr.slice(-1500)).toBeTruthy();
  const report = JSON.parse(line!) as { ok: boolean; task: string; problems: string[]; detections: number };
  console.log('B03 runtime compare', line);
  expect(report.task).toBe('detection');
  expect(report.ok, JSON.stringify(report)).toBe(true);
  expect(report.detections, 'the comparison must cover real detections').toBeGreaterThan(0);

  // asking again reuses the package (the same file, no new conversion)
  const again = await call<{ job_id: string; package: string }>(page, 'export.package', { name });
  expect(again.package).toBe(`${name}-onnx-fp32.btpkg`);
});
