/**
 * B-02 Detection pipeline end to end in the real app: real Electron, engine host, local License Server and the real
 * AI engine (PyTorch). Create a Detection Project -> import synthetic pictures -> draw boxes and polygons with the
 * mouse -> check they are in project.db and come back after the editor is reopened -> train (pretrained backbone from
 * the test weights folder) -> the training manifest carries every drawn shape (a polygon's bounding box = the object)
 * -> evaluation -> native export on disk -> test a new picture with the exported model.
 * Pictures are synthetic (one orange block on a dark background, sample data only). The numbers measured here say
 * nothing about accuracy on real data.
 * Skipped when the AI engine venv or the test weights (BT_TEST_WEIGHTS_DIR) are not installed on this machine.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { APP_DIR, SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

const ENGINE_PY = path.resolve(APP_DIR, '..', 'engine', '.venv', 'Scripts', 'python.exe');
const WEIGHT = 'mobilenet_v3_large-5c1a4163.pth'; // the Detection backbone starts from these ImageNet weights
// Test-only weights folder (engine/devtools/fetch_weights.py), never the user's profile.
const WEIGHTS_DIR = process.env['BT_TEST_WEIGHTS_DIR'] ?? '';
const WEIGHTS_SRC = WEIGHTS_DIR ? path.join(WEIGHTS_DIR, WEIGHT) : '';
const READY = existsSync(ENGINE_PY) && existsSync(WEIGHTS_SRC);
const W = 320;
const H = 240;
const PICTURES = 20;

type Rect = [number, number, number, number]; // x, y, width, height in picture pixels
type Row = [number, string, string]; // image_id, kind, geometry

let server: LicenseServer;
let profile: string;
let work: string;
let app: ElectronApplication | undefined;

test.describe.configure({ mode: 'serial' });
test.skip(!READY, 'AI engine venv or test weights (BT_TEST_WEIGHTS_DIR) not installed');

/** Synthetic pictures with one orange block each; returns sha256 -> the block's rectangle. */
function makePictures(folder: string, count: number, seed: number): Record<string, Rect> {
  const script = [
    'import hashlib, json, random, sys',
    'from pathlib import Path',
    'from PIL import Image, ImageDraw',
    'out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)',
    'rnd = random.Random(int(sys.argv[3])); rects = {}',
    'for i in range(int(sys.argv[2])):',
    `    im = Image.new("RGB", (${String(W)}, ${String(H)}), tuple(rnd.randint(10, 60) for _ in range(3)))`,
    '    w, h = rnd.randint(70, 110), rnd.randint(50, 90)',
    `    x, y = rnd.randint(15, ${String(W)} - w - 15), rnd.randint(15, ${String(H)} - h - 15)`,
    '    ImageDraw.Draw(im).rectangle([x, y, x + w - 1, y + h - 1], fill=(230, rnd.randint(100, 140), 40))',
    '    f = out / f"part-{i}.png"; im.save(f)',
    '    rects[hashlib.sha256(f.read_bytes()).hexdigest()] = [x, y, w, h]',
    'print(json.dumps(rects))',
  ].join('\n');
  const res = spawnSync(PYTHON, ['-c', script, folder, String(count), String(seed)], { encoding: 'utf8' });
  expect(res.status, res.stderr).toBe(0);
  return JSON.parse(res.stdout) as Record<string, Rect>;
}

function query(projectDir: string, sql: string): unknown {
  const script = [
    'import json, sqlite3, sys',
    'c = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)',
    'print(json.dumps(c.execute(sys.argv[2]).fetchall()))',
  ].join('\n');
  const res = spawnSync(PYTHON, ['-c', script, path.join(projectDir, 'project.db'), sql], {
    encoding: 'utf8',
  });
  expect(res.status, res.stderr).toBe(0);
  return JSON.parse(res.stdout);
}

function bounds(points: number[][]): Rect {
  const xs = points.map((p) => p[0]!);
  const ys = points.map((p) => p[1]!);
  return [
    Math.min(...xs),
    Math.min(...ys),
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
  ];
}

function near(a: Rect, b: Rect, tol: number): boolean {
  return a.every((v, i) => Math.abs(v - b[i]!) <= tol);
}

function iou(a: Rect, b: Rect): number {
  const ix = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const iy = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  const inter = ix * iy;
  return inter / (a[2] * a[3] + b[2] * b[3] - inter);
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

/** The picture shown in the editor, once it has loaded. */
async function shownImage(page: Page, notId = -1): Promise<number> {
  const handle = await page.waitForFunction(
    (prev) => {
      const img = document.querySelector('.shape__canvas img');
      if (!(img instanceof HTMLImageElement) || !img.complete || img.naturalWidth === 0) return null;
      const id = Number(/bt-image:\/\/full\/(\d+)/.exec(img.getAttribute('src') ?? '')?.[1] ?? NaN);
      return Number.isNaN(id) || id === prev ? null : id;
    },
    notId,
    { timeout: 30_000 },
  );
  return (await handle.jsonValue()) as number;
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18097);
  profile = newProfile();
  work = newProfile();
  mkdirSync(path.join(profile, 'weights'), { recursive: true });
  copyFileSync(WEIGHTS_SRC, path.join(profile, 'weights', WEIGHT));
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server.stop();
  for (const dir of [profile, work]) if (dir) rmSync(dir, { recursive: true, force: true });
});

/** B-10: the Detection confusion matrix on the page equals evaluation.json and agrees with its per-class counts. */
async function checkConfusion(page: Page, evaluation: Record<string, unknown>): Promise<number[][]> {
  const m = evaluation['confusion_matrix'] as number[][];
  const perClass = evaluation['per_class'] as { support: number; tp: number; fp: number }[];
  const n = perClass.length;
  expect(m).toHaveLength(n + 1);
  perClass.forEach((pc, c) => {
    expect(m[c]!.reduce((a, b) => a + b, 0)).toBe(pc.support);
    expect(m[c]![c]).toBe(pc.tp);
    expect(m.reduce((a, row) => a + row[c]!, 0) - m[c]![c]!).toBe(pc.fp);
  });
  const table = page.getByTestId('evaluation-detection-confusion');
  await expect(table).toBeVisible();
  const shown = await table
    .locator('tbody tr')
    .evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent)));
  expect(shown).toEqual(m.map((row, i) => row.map((v, j) => (i === n && j === n ? '—' : String(v)))));
  await expect(page.getByTestId('evaluation-detection-confusion-rule')).toContainText('IoU ≥ 0.50');
  return m;
}

test('detection: draw boxes and polygons, train, evaluate, export and test in the real app', async () => {
  test.setTimeout(1_500_000);
  const rects = makePictures(path.join(work, 'pictures'), PICTURES, 7);
  const evidence: Record<string, unknown> = {};
  app = await launch(profile, server.configPath);
  const page = await mainWindow(app);
  await activate(page, 'sample1@example.com', server.password);

  // 1. Detection Project, 2. import, one Class
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('Detect ตัวอย่าง');
  await page.getByTestId('project-task-detection').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('Detect ตัวอย่าง', { timeout: 30_000 });
  const projectDir = await page.evaluate(async () => {
    const res = await window.forge?.project.current();
    return res?.ok && res.value ? res.value.path : '';
  });
  expect(projectDir).not.toBe('');
  await go(page, 'dataset');
  await answerDialog(app, [path.join(work, 'pictures')]);
  await page.getByTestId('dataset-import-folder').click();
  await expect(page.getByTestId('dataset-import-status')).toContainText('เสร็จ', { timeout: 60_000 });
  await page.getByTestId('dataset-new-class').fill('part');
  await page.getByTestId('dataset-add-class').click();
  const sha = new Map(query(projectDir, 'SELECT id, sha256 FROM image') as [number, string][]);
  expect(sha.size).toBe(PICTURES);

  // 3-4. Every picture: even ones get a box (drag), odd ones a polygon (four clicks + Enter) around the block
  await go(page, 'annotation');
  const surface = page.getByTestId('shape-surface');
  await expect(surface).toBeVisible({ timeout: 30_000 });
  // 100% zoom is wider and taller than the test window: zoom out so the whole picture is on screen
  await page.getByRole('button', { name: '−', exact: true }).click();
  await page.getByRole('button', { name: '−', exact: true }).click();
  await expect(page.getByText('50%', { exact: true })).toBeVisible();
  const drawn = new Map<number, { kind: 'box' | 'polygon'; rect: Rect }>();
  const kind = (i: number): string => (i % 2 === 0 ? 'rect[data-testid="shape-box"]' : 'polygon');
  let id = await shownImage(page);
  for (let i = 0; i < PICTURES; i++) {
    const rect = rects[sha.get(id)!]!;
    await surface.scrollIntoViewIfNeeded();
    const b = await surface.boundingBox();
    if (!b) throw new Error('no drawing surface');
    const at = (px: number, py: number): [number, number] => [
      b.x + (b.width * px) / W,
      b.y + (b.height * py) / H,
    ];
    const [x, y, w, h] = rect;
    // every point drawn below is on the picture itself, not under another element
    for (const [px, py] of [
      [x, y],
      [x + w, y + h],
    ] as const) {
      const [sx, sy] = at(px, py);
      const hit = await page.evaluate(
        ([cx, cy]) => document.elementFromPoint(cx!, cy!)?.closest('[data-testid="shape-surface"]') !== null,
        [sx, sy],
      );
      expect(hit, `picture point ${String(px)},${String(py)} is not on the drawing surface`).toBe(true);
    }
    if (i % 2 === 0) {
      await page.getByTestId('tool-box').click();
      await page.mouse.move(...at(x, y));
      await page.mouse.down();
      await page.mouse.move(...at(x + w / 2, y + h / 2), { steps: 4 });
      await page.mouse.move(...at(x + w, y + h), { steps: 4 });
      await page.mouse.up();
      drawn.set(id, { kind: 'box', rect });
    } else {
      await page.getByTestId('tool-polygon').click();
      for (const [px, py] of [
        [x, y],
        [x + w, y],
        [x + w, y + h],
        [x, y + h],
      ] as const) {
        await page.mouse.click(...at(px, py));
      }
      await page.keyboard.press('Enter');
      drawn.set(id, { kind: 'polygon', rect });
    }
    // the shape is on this picture (not dropped while the picture was still loading), then confirmed saved
    await expect(surface.locator(kind(i))).toHaveCount(1, { timeout: 15_000 });
    await expect(page.getByTestId('shape-save-status')).toHaveText('บันทึกแล้ว', { timeout: 15_000 });
    if (i < PICTURES - 1) {
      await page.getByTestId('annotation-stage').focus();
      await page.keyboard.press('ArrowRight');
      id = await shownImage(page, id);
      // the editor takes edits only once this picture's shapes are loaded (copy-previous is enabled then)
      await expect(page.getByTestId('copy-previous')).toBeEnabled({ timeout: 15_000 });
      await expect(surface.locator('rect[data-testid="shape-box"], polygon')).toHaveCount(0);
    }
  }

  // 5. In project.db exactly as drawn (a few pixels of mouse rounding allowed)
  const rows = query(
    projectDir,
    "SELECT image_id, kind, geometry FROM annotation WHERE kind != 'label'",
  ) as Row[];
  expect(rows).toHaveLength(PICTURES);
  for (const [imageId, kind, geo] of rows) {
    const want = drawn.get(imageId)!;
    expect(kind).toBe(want.kind);
    const got = kind === 'box' ? (JSON.parse(geo) as Rect) : bounds(JSON.parse(geo) as number[][]);
    expect(near(got, want.rect, 4), `${kind} ${geo} vs ${JSON.stringify(want.rect)}`).toBe(true);
  }
  evidence['saved'] = {
    boxes: rows.filter((r) => r[1] === 'box').length,
    polygons: rows.filter((r) => r[1] === 'polygon').length,
  };
  // ... and back in the editor after it is closed and opened again: the shown picture has its drawn shape
  await go(page, 'dataset');
  await expect(page.getByTestId('dataset-summary')).toContainText(String(PICTURES));
  await go(page, 'annotation');
  await expect(surface).toBeVisible({ timeout: 30_000 });
  const reopened = drawn.get(await shownImage(page))!;
  if (reopened.kind === 'box')
    await expect(page.getByTestId('shape-box')).toHaveCount(1, { timeout: 15_000 });
  else await expect(surface.locator('polygon')).toHaveCount(1, { timeout: 15_000 });
  await page.screenshot({ path: path.join(SHOTS, 'detection-annotation.png'), fullPage: true });

  // 6-7. Train the Detection model (shortest preset)
  await go(page, 'training');
  await expect(page.getByTestId('training-device')).toBeVisible({ timeout: 120_000 });
  const length = page.getByRole('radiogroup', { name: 'ความยาวการ Train' });
  await length.getByText('เร็ว', { exact: true }).click();
  await page.getByTestId('training-start').click();
  await expect(page.getByTestId('training-see-results')).toBeVisible({ timeout: 1_200_000 });
  await page.screenshot({ path: path.join(SHOTS, 'detection-training.png'), fullPage: true });

  // The run's manifest is what the engine trained on: every drawn shape is there, a polygon as its points, and its
  // bounding box is the block (the engine trains a Detection polygon as that box: engine tests)
  const runsDir = path.join(projectDir, 'runs');
  const runIds = readdirSync(runsDir);
  expect(runIds).toHaveLength(1);
  const runDir = path.join(runsDir, runIds[0]!);
  const manifest = JSON.parse(readFileSync(path.join(runDir, 'manifest.json'), 'utf8')) as {
    task: string;
    config: { architecture: string; pretrained: boolean };
    items: { path: string; split: string; objects: { box?: Rect; polygon?: number[][] }[] }[];
  };
  expect(manifest.task).toBe('detection');
  expect(manifest.config.architecture).toBe('fasterrcnn_mobilenet_v3_large_fpn');
  expect(manifest.config.pretrained).toBe(true);
  expect(manifest.items).toHaveLength(PICTURES);
  const byPath = new Map(query(projectDir, 'SELECT path, sha256 FROM image') as [string, string][]);
  let polygons = 0;
  for (const item of manifest.items) {
    expect(item.objects).toHaveLength(1);
    const o = item.objects[0]!;
    const rect = rects[byPath.get(item.path)!]!;
    const got = o.polygon ? bounds(o.polygon) : o.box!;
    if (o.polygon) polygons++;
    expect(near(got, rect, 4), `${item.path}: ${JSON.stringify(o)} vs ${JSON.stringify(rect)}`).toBe(true);
  }
  expect(polygons).toBe(PICTURES / 2);
  const splits = manifest.items.reduce<Record<string, number>>(
    (m, it) => ({ ...m, [it.split]: (m[it.split] ?? 0) + 1 }),
    {},
  );
  evidence['manifest'] = { items: manifest.items.length, polygons, splits, config: manifest.config };
  const artifacts = readdirSync(runDir);
  expect(artifacts).toEqual(expect.arrayContaining(['best.pt', 'evaluation.json']));
  const run = query(projectDir, 'SELECT id, status, base_model FROM training_run') as [
    number,
    string,
    string,
  ][];
  expect(run).toHaveLength(1);
  expect(run[0]![1]).toBe('completed');
  evidence['run'] = { db: run[0], artifacts };

  // 8. Evaluation of that run on its Test pictures
  await page.getByTestId('training-see-results').click();
  await expect(page.getByTestId('evaluation-kpis')).toContainText('mAP@0.5', { timeout: 30_000 });
  await expect(page.getByTestId('evaluation-per-class')).toContainText('part');
  const evaluation = JSON.parse(readFileSync(path.join(runDir, 'evaluation.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  expect(evaluation['objects']).toBe(splits['test']);
  // B-10: the Detection confusion matrix; Detection has no Dice
  await expect(page.getByTestId('evaluation-dice')).toHaveCount(0);
  evidence['b10'] = { dice: evaluation['dice'], confusion_matrix: await checkConfusion(page, evaluation) };
  evidence['evaluation'] = Object.fromEntries(
    ['map50', 'map', 'precision', 'recall', 'f1', 'mean_iou', 'objects'].map((k) => [k, evaluation[k]]),
  );
  await page.screenshot({ path: path.join(SHOTS, 'detection-evaluation.png'), fullPage: true });

  // 9-10. Native export (checked before / after by the engine) on disk
  await go(page, 'export');
  await page.getByTestId('export-run').first().click();
  await expect(page.getByTestId('export-list').locator('li')).toHaveCount(1, { timeout: 300_000 });
  const exports = readdirSync(path.join(projectDir, 'exports'));
  expect(exports).toHaveLength(1);
  const exportDir = path.join(projectDir, 'exports', exports[0]!);
  expect(existsSync(path.join(exportDir, 'model.safetensors'))).toBe(true);
  const native = JSON.parse(readFileSync(path.join(exportDir, 'native.json'), 'utf8')) as {
    task: string;
    classes: { name: string }[];
  };
  expect(native.task).toBe('detection');
  expect(native.classes.map((c) => c.name)).toEqual(['part']);
  evidence['export'] = { name: exports[0], files: readdirSync(exportDir) };

  // 11-12. A new picture through the exported model: Class name, score and a box in that picture's pixels
  const check = makePictures(path.join(work, 'check'), 1, 99);
  const want = Object.values(check)[0]!;
  await answerDialog(app, [path.join(work, 'check', 'part-0.png')]);
  await page.getByRole('button', { name: 'ทดสอบกับรูปภาพ' }).click();
  const first = page.getByTestId('export-detections').locator('li').first();
  await expect(first).toContainText('part', { timeout: 180_000 });
  const text = (await first.textContent()) ?? '';
  const m = /\[(-?\d+), (-?\d+), (\d+), (\d+)\] px/.exec(text);
  expect(m, text).not.toBeNull();
  const got = m!.slice(1, 5).map(Number) as Rect;
  expect(got[0] >= 0 && got[1] >= 0 && got[0] + got[2] <= W + 1 && got[1] + got[3] <= H + 1, text).toBe(true);
  evidence['inference'] = {
    text: text.trim(),
    box: got,
    object: want,
    iou: Number(iou(got, want).toFixed(3)),
  };
  // the box must lie on the block (format and coordinates check, not an accuracy claim)
  expect(iou(got, want), text).toBeGreaterThan(0.5);
  await expect(page.getByTestId('export-preview').locator('svg rect').first()).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, 'detection-export-test.png'), fullPage: true });
  writeFileSync(path.join(SHOTS, 'detection-pipeline.json'), JSON.stringify(evidence, null, 2));
});
