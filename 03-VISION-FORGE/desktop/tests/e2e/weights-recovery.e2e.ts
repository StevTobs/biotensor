/**
 * B-14 pretrained weights recovery in the real app: real Electron, engine host, local License Server and the real AI
 * engine (PyTorch). Nothing is downloaded here: the download job itself is tested in the host with a fake fetcher.
 * - missing: the Training page names the missing file, its size and where it would come from; no download starts
 * - damaged (right size, wrong bytes): the model list cannot tell, training is refused by the engine's SHA-256
 *   check (BT-ENG-3005) and the page then shows the file as damaged
 * - already present: no warning, and a repair finds nothing to fetch and rewrites nothing
 * Profiles and weights are test copies (the good weights come from BT_TEST_WEIGHTS_DIR), never the user's.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { APP_DIR, SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

const ENGINE_PY = path.resolve(APP_DIR, '..', 'engine', '.venv', 'Scripts', 'python.exe');
const MOBILENET = 'mobilenet_v3_large-5c1a4163.pth';
const RESNET = 'resnet18-f37072fd.pth';
const WEIGHTS_DIR = process.env['BT_TEST_WEIGHTS_DIR'] ?? '';
const READY =
  existsSync(ENGINE_PY) &&
  !!WEIGHTS_DIR &&
  [MOBILENET, RESNET].every((f) => existsSync(path.join(WEIGHTS_DIR, f)));

let server: LicenseServer;
let licensed: string;
let work: string;
const apps: ElectronApplication[] = [];
const dirs: string[] = [];

test.describe.configure({ mode: 'serial' });
test.skip(!READY, 'AI engine venv or test weights (BT_TEST_WEIGHTS_DIR) not installed');

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18096);
  licensed = newProfile();
  work = newProfile();
  const first = await launch(licensed, server.configPath);
  await activate(await mainWindow(first), 'sample1@example.com', server.password);
  await first.close();
  const script = [
    'import random, sys',
    'from pathlib import Path',
    'from PIL import Image, ImageDraw',
    'out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True); rnd = random.Random(5)',
    'for i in range(8):',
    '    im = Image.new("RGB", (160, 120), (20, 30, 40))',
    '    ImageDraw.Draw(im).rectangle([30 + i * 3, 30, 90 + i * 3, 80], fill=(230, 150, 40))',
    '    im.save(out / f"pic-{i}.png")',
  ].join('\n');
  const res = spawnSync(PYTHON, ['-c', script, path.join(work, 'pics')], { encoding: 'utf8' });
  expect(res.status, res.stderr).toBe(0);
});

test.afterEach(async () => {
  for (const a of apps.splice(0)) await a.close().catch(() => {});
});

test.afterAll(async () => {
  await server.stop();
  for (const d of [licensed, work, ...dirs])
    rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

async function start(
  weights: Record<string, Buffer | string>,
): Promise<{ app: ElectronApplication; page: Page; profile: string }> {
  const profile = newProfile(licensed);
  dirs.push(profile);
  const dir = path.join(profile, 'weights');
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(weights))
    if (typeof body === 'string') copyFileSync(body, path.join(dir, name));
    else writeFileSync(path.join(dir, name), body);
  const app = await launch(profile, server.configPath);
  apps.push(app);
  return { app, page: await mainWindow(app), profile };
}

async function call<T>(page: Page, method: string, params: Record<string, unknown>): Promise<T> {
  const res = await page.evaluate(async ([m, p]) => window.forge!.work.call(m as never, p as never), [
    method,
    params,
  ] as const);
  if (!res.ok) throw new Error(`${method}: ${JSON.stringify(res.error)}`);
  const value: unknown = res.value;
  return value as T;
}

/** A Detection Project with 8 pictures (imported through the folder dialog), one box each. */
async function detectionProject(app: ElectronApplication, page: Page, name: string): Promise<void> {
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill(name);
  await page.getByTestId('project-task-detection').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText(name, { timeout: 30_000 });
  await page.evaluate(() => {
    window.location.hash = '#/dataset';
  });
  await app.evaluate(
    ({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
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
  expect(list.items).toHaveLength(8);
  for (const [i, it] of list.items.entries())
    await call(page, 'annotation.saveShapes', {
      image_id: it.id,
      shapes: [{ class_id: cls.id, kind: 'box', box: [30 + i * 3, 30, 60, 50] }],
    });
}

async function trainingPage(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.location.hash = '#/training';
  });
  await expect(page.getByTestId('training-device')).toBeVisible({ timeout: 120_000 });
}

function hostLog(profile: string): string {
  const dir = path.join(profile, 'logs');
  return existsSync(dir)
    ? readdirSync(dir)
        .map((f) => readFileSync(path.join(dir, f), 'utf8'))
        .join('\n')
    : '';
}

test('missing weights: the Training page names the file, size and source, and downloads nothing', async () => {
  test.setTimeout(300_000);
  const { app, page, profile } = await start({ [RESNET]: path.join(WEIGHTS_DIR, RESNET) });
  await detectionProject(app, page, 'Weights หาย');
  await trainingPage(page);
  const card = page.getByTestId('weights-recovery');
  await expect(card).toBeVisible();
  await expect(page.getByTestId('weights-files')).toContainText(MOBILENET);
  await expect(page.getByTestId('weights-files')).toContainText('21 MB');
  await expect(page.getByTestId('weights-files')).toContainText('ไม่มีไฟล์');
  await expect(page.getByTestId('weights-files')).not.toContainText(RESNET);
  await expect(card).toContainText('download.pytorch.org');
  await expect(page.getByTestId('weights-repair')).toBeEnabled();
  await page.screenshot({ path: path.join(SHOTS, 'b14-missing.png'), fullPage: true });
  // nothing was downloaded or started on its own
  expect(existsSync(path.join(profile, 'weights', MOBILENET))).toBe(false);
  expect(readdirSync(path.join(profile, 'weights')).filter((f) => f.endsWith('.part'))).toEqual([]);
  expect(hostLog(profile)).not.toContain('weights_repaired');
});

test('damaged weights of the right size: the engine refuses them and the page shows the file as damaged', async () => {
  test.setTimeout(600_000);
  const damaged = Buffer.alloc(statSync(path.join(WEIGHTS_DIR, MOBILENET)).size, 7);
  const { app, page, profile } = await start({
    [MOBILENET]: damaged,
    [RESNET]: path.join(WEIGHTS_DIR, RESNET),
  });
  await detectionProject(app, page, 'Weights เสีย');
  await trainingPage(page);
  await expect(page.getByTestId('weights-recovery')).toHaveCount(0); // the size is right: the list cannot tell
  await page.getByTestId('training-start').click();
  await expect(page.getByTestId('weights-files')).toContainText('ไฟล์เสีย', { timeout: 240_000 });
  await expect(page.getByTestId('weights-files')).toContainText(MOBILENET);
  await expect(page.getByText('ไม่ตรงกับที่ตรวจสอบไว้').first()).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'b14-damaged.png'), fullPage: true });
  // the damaged file is left as it was (only a repair the user starts replaces it)
  expect(readFileSync(path.join(profile, 'weights', MOBILENET)).equals(damaged)).toBe(true);
});

test('weights already present: no warning, and a repair fetches and rewrites nothing', async () => {
  test.setTimeout(300_000);
  const { app, page, profile } = await start({
    [MOBILENET]: path.join(WEIGHTS_DIR, MOBILENET),
    [RESNET]: path.join(WEIGHTS_DIR, RESNET),
  });
  await detectionProject(app, page, 'Weights ครบ');
  await trainingPage(page);
  await expect(page.getByTestId('weights-recovery')).toHaveCount(0);
  const status = await call<{ files: { state: string }[] }>(page, 'ai.weights', { verify: true });
  expect(status.files.map((f) => f.state)).toEqual(['ok', 'ok']);
  const before = statSync(path.join(profile, 'weights', MOBILENET)).mtimeMs;
  const { job_id, bytes } = await call<{ job_id: string; bytes: number }>(page, 'ai.repairWeights', {});
  expect(bytes).toBe(0);
  let job = { status: 'running', result: null as { fetched: string[] } | null };
  await expect
    .poll(async () => {
      job = await call(page, 'job.get', { id: job_id });
      return job.status;
    })
    .toBe('completed');
  expect(job.result?.fetched).toEqual([]);
  expect(statSync(path.join(profile, 'weights', MOBILENET)).mtimeMs).toBe(before);
});
