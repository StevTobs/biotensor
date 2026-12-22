/**
 * Core pipeline end to end: real Electron, engine host, local License Server, the real AI engine (PyTorch) and a real
 * Project in a temporary folder. Import sample pictures -> classes and labels -> train -> evaluate -> export ->
 * test prediction. Pictures are synthetic shapes made in the test (sample data only).
 * Skipped when the AI engine venv or the pretrained weights are not installed on this machine.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { APP_DIR, SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

const ENGINE_PY = path.resolve(APP_DIR, '..', 'engine', '.venv', 'Scripts', 'python.exe');
const WEIGHT = 'mobilenet_v3_large-5c1a4163.pth';
// Test-only weights folder (engine/devtools/fetch_weights.py), never the user's profile.
const WEIGHTS_DIR = process.env['BT_TEST_WEIGHTS_DIR'] ?? '';
const WEIGHTS_SRC = WEIGHTS_DIR ? path.join(WEIGHTS_DIR, WEIGHT) : '';
const READY = existsSync(ENGINE_PY) && existsSync(WEIGHTS_SRC);

let server: LicenseServer;
let profile: string;
let work: string;
let app: ElectronApplication | undefined;

test.describe.configure({ mode: 'serial' });
test.skip(!READY, 'AI engine venv or pretrained weights not installed');

/** Synthetic circle / square pictures, written with Pillow from the engine host venv. */
function makePictures(folder: string, shape: 'circle' | 'square', count: number, seed: number): void {
  const script = [
    'import random, sys',
    'from pathlib import Path',
    'from PIL import Image, ImageDraw',
    'out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)',
    'rnd = random.Random(int(sys.argv[4]))',
    'for i in range(int(sys.argv[3])):',
    '    im = Image.new("RGB", (96, 96), tuple(rnd.randint(0, 80) for _ in range(3)))',
    '    d = ImageDraw.Draw(im); x, y, r = rnd.randint(30, 66), rnd.randint(30, 66), rnd.randint(14, 24)',
    '    c = tuple(rnd.randint(160, 255) for _ in range(3))',
    '    (d.ellipse if sys.argv[2] == "circle" else d.rectangle)([x - r, y - r, x + r, y + r], fill=c)',
    '    im.save(out / f"{sys.argv[2]}-{i}.png")',
  ].join('\n');
  const res = spawnSync(PYTHON, ['-c', script, folder, shape, String(count), String(seed)], {
    encoding: 'utf8',
  });
  expect(res.status, res.stderr).toBe(0);
}

/** A 3-second synthetic WebM (VP8, playable in the app): circles, written with OpenCV from the engine host venv. */
function makeVideo(file: string, codec = 'VP80'): void {
  const hostPy = path.resolve(APP_DIR, '..', 'host', '.venv', 'Scripts', 'python.exe');
  const script = [
    'import sys, cv2, numpy as np',
    `w = cv2.VideoWriter(sys.argv[1], cv2.VideoWriter_fourcc(*"${codec}"), 10, (96, 96))`,
    'for i in range(30):',
    '    f = np.full((96, 96, 3), 30, np.uint8); cv2.circle(f, (30 + i, 48), 20, (230, 200, 90), -1); w.write(f)',
    'w.release()',
  ].join('\n');
  const res = spawnSync(hostPy, ['-c', script, file], { encoding: 'utf8' });
  expect(res.status, res.stderr).toBe(0);
}

async function answerDialog(a: ElectronApplication, picked: string[]): Promise<void> {
  await a.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: files.length === 0, filePaths: files });
  }, picked);
}

async function go(page: Page, route: string): Promise<void> {
  await page.evaluate((r) => {
    window.location.hash = `#/${r}`;
  }, route);
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18096);
  profile = newProfile();
  work = newProfile();
  mkdirSync(path.join(profile, 'weights'), { recursive: true });
  copyFileSync(WEIGHTS_SRC, path.join(profile, 'weights', WEIGHT));
  makePictures(path.join(work, 'pictures', 'circle'), 'circle', 10, 1);
  makePictures(path.join(work, 'pictures', 'square'), 'square', 10, 2);
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server.stop();
  for (const dir of [profile, work]) if (dir) rmSync(dir, { recursive: true, force: true });
});

test('import, label, train, evaluate, export and test a model in the real app', async () => {
  test.setTimeout(600_000);
  app = await launch(profile, server.configPath);
  const page = await mainWindow(app);
  await activate(page, 'sample1@example.com', server.password);

  // Create a classification Project in the temporary folder
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('Shapes ตัวอย่าง');
  await page.getByTestId('project-task-classification').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('Shapes ตัวอย่าง', { timeout: 30_000 });

  // Import the circle folder, make the class, label all; then the squares
  await go(page, 'dataset');
  for (const [shape, key] of [
    ['circle', '1'],
    ['square', '2'],
  ] as const) {
    await page.getByTestId('dataset-new-class').fill(shape);
    await page.getByTestId('dataset-add-class').click();
    await answerDialog(app, [path.join(work, 'pictures', shape)]);
    await page.getByTestId('dataset-import-folder').click();
    await expect(page.getByTestId('dataset-import-status')).toContainText('เสร็จ', { timeout: 60_000 });
    await page.getByRole('button', { name: /ยังไม่ติดป้าย/ }).click();
    await expect(page.getByTestId('dataset-tile')).toHaveCount(10);
    await page.getByTestId('dataset-tile').first().click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press(key);
    await expect(page.getByTestId('dataset-tile')).toHaveCount(0);
  }
  await expect(page.getByTestId('dataset-summary')).toContainText('20');
  await page.screenshot({ path: path.join(SHOTS, 'core-dataset.png'), fullPage: true });

  // Train (shortest preset)
  await go(page, 'training');
  await expect(page.getByTestId('training-device')).toBeVisible({ timeout: 120_000 });
  const length = page.getByRole('radiogroup', { name: 'ความยาวการ Train' });
  await length.getByText('เร็ว', { exact: true }).click();
  await expect(length.getByRole('radio', { name: /เร็ว/ })).toBeChecked();
  await page.getByTestId('training-start').click();
  await expect(page.getByTestId('training-see-results')).toBeVisible({ timeout: 420_000 });
  await page.screenshot({ path: path.join(SHOTS, 'core-training.png'), fullPage: true });

  // BT-04.01.13 / 14: the finished training is listed in the job manager and announced in the notifications.
  await page.getByTestId('status-jobs').click();
  await expect(
    page.getByTestId('jobs-panel').getByTestId('jobs-item').filter({ hasText: 'Train โมเดล' }).first(),
  ).toContainText('เสร็จแล้ว', { timeout: 15_000 });
  await page.keyboard.press('Escape');
  await page.getByTestId('status-notices').click();
  await expect(page.getByTestId('notices-panel')).toContainText('Train โมเดล เสร็จแล้ว', { timeout: 15_000 });
  await page.keyboard.press('Escape');

  // Evaluation
  await page.getByTestId('training-see-results').click();
  await expect(page.getByTestId('evaluation-kpis')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('evaluation-confusion')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'core-evaluation.png'), fullPage: true });

  // BT-04.06.15 model versions; BT-04.06.16 PDF report (when the licence includes it)
  await expect(page.getByTestId('model-versions')).toContainText('v1');
  if (await page.getByTestId('evaluation-pdf').isVisible()) {
    const pdf = path.join(work, 'report.pdf');
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
    }, pdf);
    await page.getByTestId('evaluation-pdf').click();
    await expect(page.getByTestId('evaluation-pdf-note')).toContainText('report.pdf', { timeout: 60_000 });
    expect(readFileSync(pdf).subarray(0, 5).toString('latin1')).toBe('%PDF-');
  }

  // Export, then test with a new picture
  await go(page, 'export');
  await page.getByTestId('export-run').first().click();
  await expect(page.getByTestId('export-list').locator('li')).toHaveCount(1, { timeout: 180_000 });
  makePictures(path.join(work, 'check'), 'circle', 1, 99);
  await answerDialog(app, [path.join(work, 'check', 'circle-0.png')]);
  await page.getByRole('button', { name: 'ทดสอบกับรูปภาพ' }).click();
  await expect(page.getByTestId('export-predict').locator('li').first()).toContainText(/circle|square/, {
    timeout: 120_000,
  });
  // the tested picture is shown with the predicted Class on it
  await expect(page.getByTestId('export-preview').locator('img')).toHaveAttribute('src', /^data:image\/png/);
  await expect(page.getByTestId('export-preview-label')).toContainText(/circle|square/);
  // BT-04.06.13 inference speed on this computer
  await page.getByTestId('export-speed-run').first().click();
  await expect(page.getByTestId('export-speed-result').first()).toContainText('ms', { timeout: 120_000 });
  // BT-04.06.11 video test: the tested part plays in the app with the Class of the moment on it
  const clip = path.join(work, 'check', 'clip.webm');
  makeVideo(clip);
  await answerDialog(app, [clip]);
  await page.getByTestId('export-video-run').first().click();
  await expect(page.getByTestId('export-video-result')).toBeVisible({ timeout: 120_000 });
  const player = page.getByTestId('export-video-player').locator('video');
  await expect(player).toHaveAttribute('src', /^bt-video:\/\/clip\//);
  await expect
    .poll(() => player.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 30_000 })
    .toBeGreaterThan(0);
  await expect
    .poll(() => player.evaluate((v: HTMLVideoElement) => v.duration), { timeout: 30_000 })
    .toBeGreaterThan(2);
  await expect(page.getByTestId('export-video-label')).toContainText(/circle|square/);
  await expect(page.getByText(/^(Time \(s\)|เวลา \(วินาที\))$/)).toHaveCount(0); // no per-frame table
  await page.screenshot({ path: path.join(SHOTS, 'core-export.png'), fullPage: true });
  // an AVI cannot play in the app: the tested frames (kept by the host) are shown with their result instead
  const avi = path.join(work, 'check', 'clip.avi');
  makeVideo(avi, 'MJPG');
  await answerDialog(app, [avi]);
  await page.getByTestId('export-video-run').first().click();
  const frames = page.getByTestId('export-video-frames');
  await expect(frames.locator('img')).toHaveAttribute('src', /^bt-image:\/\/preview\/[0-9a-f-]{36}\/0$/, {
    timeout: 120_000,
  });
  await expect
    .poll(() => frames.locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth), { timeout: 30_000 })
    .toBe(96);
  await expect(page.getByTestId('export-video-label')).toContainText(/circle|square/);
  await page.screenshot({ path: path.join(SHOTS, 'core-export-avi.png'), fullPage: true });

  // The export is on disk inside the Project
  const projects = path.join(profile, 'projects');
  const project = readdirSync(projects).find((n) => n.startsWith('Shapes'));
  expect(project).toBeDefined();
  const exported = readdirSync(path.join(projects, project!, 'exports'));
  expect(exported).toHaveLength(1);
  expect(existsSync(path.join(projects, project!, 'exports', exported[0]!, 'model.safetensors'))).toBe(true);

  // BT-04.07 Workflow: Input → the exported model → CSV, checked by the host (licence AI-node limit), run on
  // the Project's pictures, and the result file is written inside the Project
  await go(page, 'workflow');
  await page.locator('[data-testid="workflow-node-model"] .workflow__node-body').click();
  await page.getByTestId('workflow-model-select').selectOption(exported[0]!);
  await expect(page.getByTestId('workflow-problems')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId('workflow-ai-nodes')).toContainText('AI Node 1');
  await page.getByTestId('workflow-name').fill('ตัวอย่าง flow');
  await page.getByTestId('workflow-save').click();
  await expect(page.getByTestId('workflow-loaded')).toContainText('v1');
  await page.getByTestId('workflow-run').click();
  await expect(page.getByTestId('workflow-result')).toContainText('workflows/runs/', { timeout: 180_000 });
  await page.screenshot({ path: path.join(SHOTS, 'core-workflow.png'), fullPage: true });
  const runs = readdirSync(path.join(projects, project!, 'workflows', 'runs'));
  expect(runs).toHaveLength(1);
  const files = readdirSync(path.join(projects, project!, 'workflows', 'runs', runs[0]!));
  expect(files.some((f) => f.endsWith('.csv'))).toBe(true);
  expect(files).toContain('workflow.json');
  // BT-04.06.18 numbers per picture are written next to the results
  expect(files.some((f) => f.endsWith('-summary.csv'))).toBe(true);
  await expect(page.getByTestId('workflow-measure')).toBeVisible();

  // BT-04.04.12 Auto Label "learn and suggest": new unlabelled pictures get suggestions from a quick model
  // trained on the checked labels, in one click
  makePictures(path.join(work, 'new'), 'circle', 2, 41);
  await go(page, 'dataset');
  await answerDialog(app, [path.join(work, 'new')]);
  await page.getByTestId('dataset-import-folder').click();
  await expect(page.getByTestId('dataset-summary')).toContainText('22', { timeout: 60_000 });
  await go(page, 'annotation');
  await page.getByTestId('autolabel').locator('summary').click();
  await page.getByTestId('autolabel-learn').click();
  await expect(page.getByTestId('autolabel-note')).toContainText('เสนอ Label ให้ 2 รูป', { timeout: 300_000 });
  await expect(page.getByTestId('autolabel-pending')).toContainText('2');
  await page.screenshot({ path: path.join(SHOTS, 'core-autolabel.png'), fullPage: true });
});
