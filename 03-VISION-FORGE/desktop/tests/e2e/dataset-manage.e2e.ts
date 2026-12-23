/**
 * B-04 Dataset management for all three tasks in the real app: real Electron, engine host, local License Server.
 * Each task: annotate through the UI (labels / boxes / polygons and a brush mask) -> Dataset tools analysis (recount)
 * -> save a version -> export it -> the files on disk are checked against what was drawn:
 * - Classification: ImageFolder (<split>/<class>/<image>, labels.csv) as before
 * - Detection: COCO boxes with the Project's classes, the pictures copied, split as the version
 * - Segmentation: COCO polygons + RLE mask; the version keeps its own copy of the mask file
 * Detection also starts training from the saved version on the Train page (the run records the version) and stops.
 * Pictures are synthetic (sample data only).
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { APP_DIR, SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

const ENGINE_PY = path.resolve(APP_DIR, '..', 'engine', '.venv', 'Scripts', 'python.exe');
const WEIGHT = 'mobilenet_v3_large-5c1a4163.pth';
const WEIGHTS_DIR = process.env['BT_TEST_WEIGHTS_DIR'] ?? '';
const WEIGHTS_SRC = WEIGHTS_DIR ? path.join(WEIGHTS_DIR, WEIGHT) : '';
const W = 320;
const H = 240;
type Rect = [number, number, number, number];

let server: LicenseServer;
let licensed: string;
let work: string;
const apps: ElectronApplication[] = [];
const dirs: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18097);
  licensed = newProfile();
  work = newProfile();
  const first = await launch(licensed, server.configPath);
  await activate(await mainWindow(first), 'sample1@example.com', server.password);
  await first.close();
});

test.afterEach(async () => {
  for (const a of apps.splice(0)) await a.close().catch(() => {});
});

test.afterAll(async () => {
  await server.stop();
  for (const d of [licensed, work, ...dirs])
    rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

async function start(): Promise<{ app: ElectronApplication; page: Page; profile: string }> {
  const profile = newProfile(licensed);
  dirs.push(profile);
  const app = await launch(profile, server.configPath);
  apps.push(app);
  return { app, page: await mainWindow(app), profile };
}

/** Synthetic pictures, one bright block each; returns sha256 -> the block [x, y, w, h]. */
function makePictures(folder: string, count: number, seed: number): Record<string, Rect> {
  const script = [
    'import hashlib, json, random, sys',
    'from pathlib import Path',
    'from PIL import Image, ImageDraw',
    'out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)',
    'rnd = random.Random(int(sys.argv[3])); rects = {}',
    'for i in range(int(sys.argv[2])):',
    `    im = Image.new("RGB", (${String(W)}, ${String(H)}), tuple(rnd.randint(10, 60) for _ in range(3)))`,
    '    w, h = rnd.randint(70, 120), rnd.randint(60, 100)',
    `    x, y = rnd.randint(20, ${String(W)} - w - 20), rnd.randint(20, ${String(H)} - h - 20)`,
    '    ImageDraw.Draw(im).rectangle([x, y, x + w - 1, y + h - 1], fill=(230, rnd.randint(100, 200), 40))',
    '    f = out / f"pic-{i}.png"; im.save(f)',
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

async function go(page: Page, route: string): Promise<void> {
  await page.evaluate((r) => {
    window.location.hash = `#/${r}`;
  }, route);
}

async function answerDialog(app: ElectronApplication, picked: string): Promise<void> {
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
  }, picked);
}

async function createAndImport(
  app: ElectronApplication,
  page: Page,
  name: string,
  task: string,
  pictures: string,
): Promise<string> {
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill(name);
  await page.getByTestId(`project-task-${task}`).click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText(name, { timeout: 30_000 });
  const projectDir = await page.evaluate(async () => {
    const res = await window.forge?.project.current();
    return res?.ok && res.value ? res.value.path : '';
  });
  expect(projectDir).not.toBe('');
  await go(page, 'dataset');
  await answerDialog(app, pictures);
  await page.getByTestId('dataset-import-folder').click();
  await expect(page.getByTestId('dataset-import-status')).toContainText('เสร็จ', { timeout: 60_000 });
  return projectDir;
}

async function addClass(page: Page, name: string): Promise<void> {
  await page.getByTestId('dataset-new-class').fill(name);
  await page.getByTestId('dataset-add-class').click();
  await expect(page.getByRole('button', { name: new RegExp(name) }).first()).toBeVisible();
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

/** Opens the editor zoomed to 50% (the whole picture on screen) and returns a picture -> screen mapper. */
async function openEditor(page: Page): Promise<void> {
  await go(page, 'annotation');
  await expect(page.getByTestId('shape-surface')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: '−', exact: true }).click();
  await page.getByRole('button', { name: '−', exact: true }).click();
  await expect(page.getByText('50%', { exact: true })).toBeVisible();
}

async function mapper(page: Page): Promise<(px: number, py: number) => [number, number]> {
  const surface = page.getByTestId('shape-surface');
  await surface.scrollIntoViewIfNeeded();
  const b = await surface.boundingBox();
  if (!b) throw new Error('no drawing surface');
  return (px, py) => [b.x + (b.width * px) / W, b.y + (b.height * py) / H];
}

async function nextPicture(page: Page, id: number): Promise<number> {
  await page.getByTestId('annotation-stage').focus();
  await page.keyboard.press('ArrowRight');
  const next = await shownImage(page, id);
  await expect(page.getByTestId('copy-previous')).toBeEnabled({ timeout: 15_000 });
  return next;
}

async function saveVersion(page: Page, name: string): Promise<number> {
  await page.getByTestId('tools-version-name').fill(name);
  await page.getByTestId('tools-freeze').click();
  await expect(page.getByTestId('tools-versions')).toContainText(name, { timeout: 90_000 });
  const note = (await page.getByTestId('tools-note').textContent()) ?? '';
  return Number(/\((\d+)\)/.exec(note)?.[1] ?? NaN);
}

/** Exports the version row named `name` into a fresh folder and returns the exported dataset folder. */
async function exportVersion(
  app: ElectronApplication,
  page: Page,
  name: string,
  out: string,
): Promise<string> {
  mkdirSync(out, { recursive: true });
  await answerDialog(app, out);
  const row = page.getByTestId('tools-versions').locator('tr', { hasText: name });
  await row.getByRole('button', { name: 'Export…' }).click();
  await expect(page.getByTestId('tools-note')).toContainText('Export Dataset เสร็จแล้ว', { timeout: 60_000 });
  const made = readdirSync(out);
  expect(made).toHaveLength(1);
  return path.join(out, made[0]!);
}

interface Coco {
  images: { id: number; file_name: string; width: number; height: number }[];
  annotations: {
    image_id: number;
    category_id: number;
    bbox: number[];
    area: number;
    segmentation: number[][] | { size: number[]; counts: number[] };
  }[];
  categories: { id: number; name: string }[];
}

function readCoco(folder: string): { meta: Record<string, unknown>; splits: Record<string, Coco> } {
  const meta = JSON.parse(readFileSync(path.join(folder, 'dataset.json'), 'utf8')) as Record<string, unknown>;
  const splits: Record<string, Coco> = {};
  for (const f of readdirSync(path.join(folder, 'annotations'))) {
    const split = /^instances_(\w+)\.json$/.exec(f)?.[1];
    if (split) splits[split] = JSON.parse(readFileSync(path.join(folder, 'annotations', f), 'utf8')) as Coco;
  }
  return { meta, splits };
}

const near = (a: number[], b: number[], tol: number) => a.every((v, i) => Math.abs(v - b[i]!) <= tol);

test('classification: analysis, version and ImageFolder export', async () => {
  test.setTimeout(300_000);
  makePictures(path.join(work, 'cls'), 8, 3);
  const { app, page } = await start();
  const projectDir = await createAndImport(
    app,
    page,
    'Dataset จัดประเภท',
    'classification',
    path.join(work, 'cls'),
  );
  for (const [name, key] of [
    ['good', '1'],
    ['bad', '2'],
  ] as const) {
    await addClass(page, name);
    await page.getByRole('button', { name: /ยังไม่ติดป้าย/ }).click();
    const tiles = page.getByTestId('dataset-tile');
    await expect(tiles).toHaveCount(name === 'good' ? 8 : 4);
    await tiles.first().click();
    await tiles.nth(3).click({ modifiers: ['Shift'] }); // four pictures each
    await page.keyboard.press(key);
    await expect(tiles).toHaveCount(name === 'good' ? 4 : 0);
  }
  await expect
    .poll(
      () => (query(projectDir, "SELECT COUNT(*) FROM annotation WHERE kind = 'label'") as number[][])[0]![0],
    )
    .toBe(8);
  await page.getByTestId('tools-analysis-refresh').click();
  await expect(page.getByTestId('tools-coverage')).toContainText('ติดป้ายแล้ว 8');
  await expect(page.getByTestId('tools-coverage')).toContainText('ยังไม่ติดป้าย 0');
  await expect(page.getByTestId('tools-export-format')).toContainText('labels.csv');
  await saveVersion(page, 'cls v1');
  const folder = await exportVersion(app, page, 'cls v1', path.join(work, 'out-cls'));
  expect(readFileSync(path.join(folder, 'dataset.json'), 'utf8')).toContain('biotensor-imagefolder');
  const csv = readFileSync(path.join(folder, 'labels.csv'), 'utf8').trim().split(/\r?\n/);
  expect(csv).toHaveLength(9);
  expect(new Set(csv.slice(1).map((l) => l.split(',')[1]))).toEqual(new Set(['good', 'bad']));
  expect(
    readdirSync(folder).filter((d) => ['train', 'val', 'test'].includes(d)).length,
  ).toBeGreaterThanOrEqual(2);
  // the source pictures in the Project are untouched
  expect(readdirSync(path.join(projectDir, 'images'), { recursive: true }).length).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: path.join(SHOTS, 'b04-classification.png'), fullPage: true });
});

test('detection: box analysis, version, COCO export and training from the version', async () => {
  test.setTimeout(600_000);
  const rects = makePictures(path.join(work, 'det'), 6, 7);
  const { app, page, profile } = await start();
  const canTrain = existsSync(ENGINE_PY) && existsSync(WEIGHTS_SRC);
  if (canTrain) {
    mkdirSync(path.join(profile, 'weights'), { recursive: true });
    copyFileSync(WEIGHTS_SRC, path.join(profile, 'weights', WEIGHT));
  }
  const projectDir = await createAndImport(app, page, 'Dataset ตรวจจับ', 'detection', path.join(work, 'det'));
  await addClass(page, 'part');
  const sha = new Map(query(projectDir, 'SELECT id, sha256 FROM image') as [number, string][]);

  await openEditor(page);
  await page.getByTestId('tool-box').click();
  let id = await shownImage(page);
  for (let i = 0; i < 6; i++) {
    const [x, y, w, h] = rects[sha.get(id)!]!;
    const at = await mapper(page);
    await page.mouse.move(...at(x, y));
    await page.mouse.down();
    await page.mouse.move(...at(x + w / 2, y + h / 2), { steps: 4 });
    await page.mouse.move(...at(x + w, y + h), { steps: 4 });
    await page.mouse.up();
    await expect(page.getByTestId('shape-surface').locator('rect[data-testid="shape-box"]')).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(page.getByTestId('shape-save-status')).toHaveText('บันทึกแล้ว', { timeout: 15_000 });
    if (i < 5) id = await nextPicture(page, id);
  }

  await go(page, 'dataset');
  await page.getByTestId('tools-analysis-refresh').click();
  await expect(page.getByTestId('tools-coverage')).toContainText('วาดวัตถุแล้ว 6');
  await expect(page.getByTestId('tools-shapes')).toContainText('กรอบ 6');
  await expect(page.getByTestId('tools-analysis')).toContainText('part (6 รูป)6');
  await expect(page.getByTestId('tools-export-format')).toContainText('COCO');
  const vid = await saveVersion(page, 'det v1');
  const folder = await exportVersion(app, page, 'det v1', path.join(work, 'out-det'));
  const { meta, splits } = readCoco(folder);
  expect(meta['format']).toBe('biotensor-coco');
  expect(meta['shapes_from']).toBe('version');
  expect(meta['images']).toBe(6);
  expect(meta['annotations']).toBe(6);
  const fileSha = new Map(query(projectDir, 'SELECT id, sha256 FROM image') as [number, string][]);
  for (const [split, coco] of Object.entries(splits)) {
    expect(coco.categories).toEqual([{ id: 1, name: 'part', supercategory: 'object' }]);
    for (const ann of coco.annotations) {
      const rect = rects[fileSha.get(ann.image_id)!]!;
      expect(near(ann.bbox, rect, 5), `${JSON.stringify(ann.bbox)} vs ${JSON.stringify(rect)}`).toBe(true);
      expect(ann.category_id).toBe(1);
    }
    for (const im of coco.images)
      expect(existsSync(path.join(folder, 'images', split, im.file_name))).toBe(true);
  }
  // the split on disk is the version's split
  const versionSplit = new Map(
    query(projectDir, `SELECT image_id, split FROM dataset_item WHERE version_id = ${String(vid)}`) as [
      number,
      string,
    ][],
  );
  for (const [split, coco] of Object.entries(splits))
    for (const im of coco.images) expect(versionSplit.get(im.id)).toBe(split);
  await page.screenshot({ path: path.join(SHOTS, 'b04-detection.png'), fullPage: true });

  if (!canTrain) {
    console.log('training from the version not tried: AI engine venv or test weights not installed');
    return;
  }
  await go(page, 'training');
  await page.getByTestId('training-version').selectOption(String(vid));
  await page.getByTestId('training-start').click();
  await expect
    .poll(() => (query(projectDir, 'SELECT COUNT(*) FROM training_run') as number[][])[0]![0], {
      timeout: 60_000,
    })
    .toBe(1);
  const [runVersion] = (query(projectDir, 'SELECT version_id FROM training_run') as number[][])[0]!;
  expect(runVersion).toBe(vid);
  const runId = (query(projectDir, 'SELECT id FROM training_run') as number[][])[0]![0]!;
  const manifest = JSON.parse(
    readFileSync(path.join(projectDir, 'runs', String(runId), 'manifest.json'), 'utf8'),
  ) as { items: { path: string; split: string; objects: unknown[] }[] };
  expect(manifest.items).toHaveLength(6);
  const idOfPath = new Map(query(projectDir, 'SELECT path, id FROM image') as [string, number][]);
  for (const it of manifest.items) {
    expect(it.split).toBe(versionSplit.get(idOfPath.get(it.path)!));
    expect(it.objects).toHaveLength(1);
  }
  await page.getByTestId('training-stop').click();
  await expect
    .poll(() => (query(projectDir, 'SELECT status FROM training_run') as string[][])[0]![0], {
      timeout: 120_000,
    })
    .toMatch(/^(cancelled|completed|interrupted)$/);
});

test('segmentation: polygons and a brush mask, version keeps the mask, COCO export with RLE', async () => {
  test.setTimeout(600_000);
  const rects = makePictures(path.join(work, 'seg'), 6, 9);
  const { app, page } = await start();
  const projectDir = await createAndImport(
    app,
    page,
    'Dataset แบ่งส่วน',
    'instance-segmentation',
    path.join(work, 'seg'),
  );
  await addClass(page, 'cell');
  const sha = new Map(query(projectDir, 'SELECT id, sha256 FROM image') as [number, string][]);

  await openEditor(page);
  let id = await shownImage(page);
  for (let i = 0; i < 6; i++) {
    const [x, y, w, h] = rects[sha.get(id)!]!;
    const at = await mapper(page);
    await page.getByTestId('tool-polygon').click();
    for (const [px, py] of [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ] as const)
      await page.mouse.click(...at(px, py));
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('shape-surface').locator('polygon')).toHaveCount(1, { timeout: 15_000 });
    await page.keyboard.press('Escape');
    if (i === 0) {
      // one brush stroke in the empty corner: a mask object
      await page.getByTestId('tool-brush').click();
      await page.mouse.move(...at(8, 8));
      await page.mouse.down();
      await page.mouse.move(...at(14, 14), { steps: 4 });
      await page.mouse.up();
      await expect
        .poll(
          () =>
            (
              query(
                projectDir,
                `SELECT COUNT(*) FROM annotation WHERE kind = 'mask' AND image_id = ${String(id)}`,
              ) as number[][]
            )[0]![0],
          { timeout: 15_000 },
        )
        .toBe(1);
    }
    await expect(page.getByTestId('shape-save-status')).toHaveText('บันทึกแล้ว', { timeout: 15_000 });
    if (i < 5) id = await nextPicture(page, id);
  }

  await go(page, 'dataset');
  await page.getByTestId('tools-analysis-refresh').click();
  await expect(page.getByTestId('tools-coverage')).toContainText('วาดวัตถุแล้ว 6');
  await expect(page.getByTestId('tools-shapes')).toContainText('Polygon 6');
  await expect(page.getByTestId('tools-shapes')).toContainText('Mask 1');
  const vid = await saveVersion(page, 'seg v1');
  const kept = readdirSync(path.join(projectDir, 'versions', `${String(vid)}-masks`));
  expect(kept).toHaveLength(1);
  const folder = await exportVersion(app, page, 'seg v1', path.join(work, 'out-seg'));
  const { meta, splits } = readCoco(folder);
  expect(meta['format']).toBe('biotensor-coco');
  expect(meta['annotations']).toBe(7);
  const anns = Object.values(splits).flatMap((c) => c.annotations);
  const polys = anns.filter((a) => Array.isArray(a.segmentation));
  const masks = anns.filter((a) => !Array.isArray(a.segmentation));
  expect(polys).toHaveLength(6);
  expect(masks).toHaveLength(1);
  for (const p of polys) {
    const rect = rects[sha.get(p.image_id)!]!;
    expect(near(p.bbox, rect, 5), `${JSON.stringify(p.bbox)} vs ${JSON.stringify(rect)}`).toBe(true);
    expect((p.segmentation as number[][])[0]).toHaveLength(8);
  }
  const rle = masks[0]!.segmentation as { size: number[]; counts: number[] };
  expect(rle.size).toEqual([H, W]);
  expect(rle.counts.reduce((a, b) => a + b, 0)).toBe(W * H);
  expect(masks[0]!.area).toBeGreaterThan(0);
  expect(masks[0]!.bbox[0]).toBeLessThan(30);
  await page.screenshot({ path: path.join(SHOTS, 'b04-segmentation.png'), fullPage: true });
});
