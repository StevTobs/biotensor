/**
 * B-11 / B-07 Instance Segmentation end to end in the real app: real Electron, engine host, local License Server and
 * the real AI engine (PyTorch). Create a Segmentation Project -> import synthetic pictures -> draw polygons with the
 * mouse -> check them in project.db and after the editor is reopened -> train (pretrained backbone from the test
 * weights folder) -> the training manifest carries every polygon -> evaluation (Mask IoU) -> native export on disk
 * -> test a new picture with two objects: each result has its own mask from the model, drawn over the picture on the
 * object (pixels read back from the screen and compared with the true shapes), still in place after the window is
 * resized and zoomed.
 * Pictures are synthetic (orange triangles on a dark background, sample data only); the numbers measured here say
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
const WEIGHT = 'mobilenet_v3_large-5c1a4163.pth'; // the Mask R-CNN backbone starts from these ImageNet weights
// Test-only weights folder (engine/devtools/fetch_weights.py), never the user's profile.
const WEIGHTS_DIR = process.env['BT_TEST_WEIGHTS_DIR'] ?? '';
const WEIGHTS_SRC = WEIGHTS_DIR ? path.join(WEIGHTS_DIR, WEIGHT) : '';
const READY = existsSync(ENGINE_PY) && existsSync(WEIGHTS_SRC);
const W = 320;
const H = 240;
const PICTURES = 20;

// the mask colours of renderer/src/views/maskOverlay.ts (MASK_COLORS), in result order
const COLORS = [
  [34, 211, 238],
  [250, 204, 21],
  [244, 114, 182],
  [74, 222, 128],
  [251, 146, 60],
  [167, 139, 250],
  [255, 255, 255],
  [239, 68, 68],
  [20, 184, 166],
  [132, 204, 22],
];

type Pt = [number, number];
type Tri = [Pt, Pt, Pt]; // apex, bottom right, bottom left (picture pixels)

let server: LicenseServer;
let profile: string;
let work: string;
let app: ElectronApplication | undefined;
let passed = false; // a failed run keeps its profile (app logs, project.db, the run folder) as evidence

test.describe.configure({ mode: 'serial' });
test.skip(!READY, 'AI engine venv or test weights (BT_TEST_WEIGHTS_DIR) not installed');

/** Synthetic pictures with two orange triangles each (left and right half); returns sha256 -> the triangles. */
function makePictures(folder: string, count: number, seed: number): Record<string, Tri[]> {
  const script = [
    'import hashlib, json, random, sys',
    'from pathlib import Path',
    'from PIL import Image, ImageDraw',
    'out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)',
    'rnd = random.Random(int(sys.argv[3])); tris = {}',
    'for i in range(int(sys.argv[2])):',
    `    im = Image.new("RGB", (${String(W)}, ${String(H)}), tuple(rnd.randint(10, 60) for _ in range(3)))`,
    '    d = ImageDraw.Draw(im); pic = []',
    '    for left in (15, 175):',
    '        w, h = rnd.randint(80, 120), rnd.randint(70, 110)',
    `        x, y = rnd.randint(left, left + 130 - w), rnd.randint(15, ${String(H)} - h - 15)`,
    '        t = [[x + w // 2, y], [x + w, y + h], [x, y + h]]',
    '        d.polygon([tuple(p) for p in t], fill=(230, rnd.randint(100, 140), 40)); pic.append(t)',
    '    f = out / f"part-{i}.png"; im.save(f)',
    '    tris[hashlib.sha256(f.read_bytes()).hexdigest()] = pic',
    'print(json.dumps(tris))',
  ].join('\n');
  const res = spawnSync(PYTHON, ['-c', script, folder, String(count), String(seed)], { encoding: 'utf8' });
  expect(res.status, res.stderr).toBe(0);
  return JSON.parse(res.stdout) as Record<string, Tri[]>;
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

/** Every point of `got` is within `tol` px of the same point of `want` (same order). */
function samePoints(got: number[][], want: number[][], tol: number): boolean {
  return (
    got.length === want.length &&
    got.every((p, i) => Math.abs(p[0]! - want[i]![0]!) <= tol && Math.abs(p[1]! - want[i]![1]!) <= tol)
  );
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

interface Rle {
  size: [number, number];
  counts: number[];
}
interface EngineResult {
  detections: { name: string; score: number; box: number[]; mask?: Rle }[];
}

/** What the engine itself answers for this picture with the exported model: the same command and defaults the
 *  app's model test runs (engine `predict`, CPU). */
function enginePredict(artifact: string, image: string): EngineResult {
  const dir = path.resolve(APP_DIR, '..', 'engine');
  const res = spawnSync(
    ENGINE_PY,
    ['-m', 'biotensor_engine.cli', 'predict', '--artifact', artifact, '--image', image],
    {
      cwd: dir,
      env: { ...process.env, PYTHONPATH: dir, PYTHONUTF8: '1' },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  expect(res.status, res.stderr.slice(-2000)).toBe(0);
  const lines = res.stdout.trim().split(/\r?\n/);
  return JSON.parse(lines[lines.length - 1]!) as EngineResult;
}

function decode(rle: Rle): Uint8Array {
  const [h, w] = rle.size;
  const out = new Uint8Array(w * h);
  let pos = 0;
  let on = false;
  for (const c of rle.counts) {
    if (on) out.fill(1, pos, pos + c);
    pos += c;
    on = !on;
  }
  return out;
}

function inTriangle(t: number[][], x: number, y: number): boolean {
  const s = (a: number[], b: number[]) => (b[0]! - a[0]!) * (y - a[1]!) - (b[1]! - a[1]!) * (x - a[0]!);
  const d = [s(t[0]!, t[1]!), s(t[1]!, t[2]!), s(t[2]!, t[0]!)];
  return d.every((v) => v >= 0) || d.every((v) => v <= 0);
}

/** The mask picture on screen, read back: for every picture pixel the result it shows (index into the result
 *  list, by colour) or -1. */
async function maskIndexOnScreen(page: Page): Promise<number[]> {
  return page.evaluate(async (colors) => {
    const href = document.querySelector('[data-testid="export-preview-masks"]')?.getAttribute('href') ?? '';
    const img = new Image();
    img.src = href;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, c.width, c.height).data;
    const out: number[] = [];
    for (let p = 0; p < c.width * c.height; p++) {
      const o = p * 4;
      // canvas -> PNG keeps colours premultiplied by the alpha: they come back within a step or two
      out.push(
        px[o + 3]! === 0
          ? -1
          : colors.findIndex(
              ([r, g, b]) =>
                Math.abs(px[o]! - r!) <= 4 &&
                Math.abs(px[o + 1]! - g!) <= 4 &&
                Math.abs(px[o + 2]! - b!) <= 4,
            ),
      );
    }
    return out;
  }, COLORS);
}

/** The tested picture and the mask picture cover the same screen area. */
async function maskOnPicture(page: Page): Promise<{ img: number[]; mask: number[] }> {
  return page.evaluate(() => {
    const r = (sel: string) => {
      const b = document.querySelector(sel)!.getBoundingClientRect();
      return [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 10) / 10);
    };
    return { img: r('[data-testid="export-preview"] img'), mask: r('[data-testid="export-preview-masks"]') };
  });
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18098);
  profile = newProfile();
  work = newProfile();
  mkdirSync(path.join(profile, 'weights'), { recursive: true });
  copyFileSync(WEIGHTS_SRC, path.join(profile, 'weights', WEIGHT));
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server.stop();
  if (passed)
    for (const dir of [profile, work])
      if (dir) rmSync(dir, { recursive: true, force: true });
      else console.log(`kept for inspection: ${profile} ${work}`);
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

test('segmentation: draw polygons, train, evaluate, export and see the masks in the real app', async () => {
  test.setTimeout(1_800_000);
  const truth = makePictures(path.join(work, 'pictures'), PICTURES, 11);
  const evidence: Record<string, unknown> = {};
  app = await launch(profile, server.configPath);
  const page = await mainWindow(app);
  await activate(page, 'sample1@example.com', server.password);

  // 1. Segmentation Project, 2. import, one Class
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('Segment ตัวอย่าง');
  await page.getByTestId('project-task-instance-segmentation').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('Segment ตัวอย่าง', { timeout: 30_000 });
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

  // 3. Every picture: a polygon around each triangle (three clicks + Enter)
  await go(page, 'annotation');
  const surface = page.getByTestId('shape-surface');
  await expect(surface).toBeVisible({ timeout: 30_000 });
  // 100% zoom is wider and taller than the test window: zoom out so the whole picture is on screen
  await page.getByRole('button', { name: '−', exact: true }).click();
  await page.getByRole('button', { name: '−', exact: true }).click();
  await expect(page.getByText('50%', { exact: true })).toBeVisible();
  await page.getByTestId('tool-polygon').click();
  let id = await shownImage(page);
  for (let i = 0; i < PICTURES; i++) {
    const tris = truth[sha.get(id)!]!;
    await surface.scrollIntoViewIfNeeded();
    const b = await surface.boundingBox();
    if (!b) throw new Error('no drawing surface');
    const at = ([px, py]: Pt): [number, number] => [b.x + (b.width * px) / W, b.y + (b.height * py) / H];
    for (const [k, tri] of tris.entries()) {
      for (const p of tri) {
        const [sx, sy] = at(p);
        const hit = await page.evaluate(
          ([cx, cy]) =>
            document.elementFromPoint(cx!, cy!)?.closest('[data-testid="shape-surface"]') !== null,
          [sx, sy],
        );
        expect(hit, `picture point ${String(p)} is not on the drawing surface`).toBe(true);
        await page.mouse.click(sx, sy);
      }
      await page.keyboard.press('Enter');
      // the polygon is on this picture (not dropped while it was still loading)
      await expect(surface.locator('polygon')).toHaveCount(k + 1, { timeout: 15_000 });
      await page.keyboard.press('Escape'); // nothing selected: the next clicks start a new polygon
    }
    await expect(page.getByTestId('shape-save-status')).toHaveText('บันทึกแล้ว', { timeout: 15_000 });
    if (i < PICTURES - 1) {
      await page.getByTestId('annotation-stage').focus();
      await page.keyboard.press('ArrowRight');
      id = await shownImage(page, id);
      // the editor takes edits only once this picture's shapes are loaded (copy-previous is enabled then)
      await expect(page.getByTestId('copy-previous')).toBeEnabled({ timeout: 15_000 });
      await expect(surface.locator('polygon')).toHaveCount(0);
    }
  }

  // 4. In project.db as drawn (a few pixels of mouse rounding allowed) and back after the editor is reopened
  const rows = query(
    projectDir,
    "SELECT image_id, kind, geometry FROM annotation WHERE kind != 'label' ORDER BY image_id, id",
  ) as [number, string, string][];
  expect(rows).toHaveLength(PICTURES * 2);
  for (const [imageId, kind, geo] of rows) {
    expect(kind).toBe('polygon');
    const pts = JSON.parse(geo) as number[][];
    const tris = truth[sha.get(imageId)!]!;
    expect(
      tris.some((t) => samePoints(pts, t, 4)),
      `${geo} vs ${JSON.stringify(tris)}`,
    ).toBe(true);
  }
  evidence['saved'] = { polygons: rows.length, pictures: PICTURES };
  await go(page, 'dataset');
  await expect(page.getByTestId('dataset-summary')).toContainText(String(PICTURES));
  await go(page, 'annotation');
  await expect(surface).toBeVisible({ timeout: 30_000 });
  await shownImage(page);
  await expect(surface.locator('polygon')).toHaveCount(2, { timeout: 15_000 });
  await page.screenshot({ path: path.join(SHOTS, 'segmentation-annotation.png'), fullPage: true });

  // 5-6. Configure (shortest preset) and train the Segmentation model
  await go(page, 'training');
  await expect(page.getByTestId('training-device')).toBeVisible({ timeout: 120_000 });
  const length = page.getByRole('radiogroup', { name: 'ความยาวการ Train' });
  await length.getByText('เร็ว', { exact: true }).click();
  await page.getByTestId('training-start').click();
  await expect(page.getByTestId('training-see-results')).toBeVisible({ timeout: 1_500_000 });
  await page.screenshot({ path: path.join(SHOTS, 'segmentation-training.png'), fullPage: true });

  // The run's manifest is what the engine trained on: every drawn polygon, as drawn
  const runsDir = path.join(projectDir, 'runs');
  const runIds = readdirSync(runsDir);
  expect(runIds).toHaveLength(1);
  const runDir = path.join(runsDir, runIds[0]!);
  const manifest = JSON.parse(readFileSync(path.join(runDir, 'manifest.json'), 'utf8')) as {
    task: string;
    config: { architecture: string; pretrained: boolean };
    items: { path: string; split: string; objects: { label: number; polygon?: number[][] }[] }[];
  };
  expect(manifest.task).toBe('instance-segmentation');
  expect(manifest.config.architecture).toBe('maskrcnn_mobilenet_v3_large_fpn');
  expect(manifest.config.pretrained).toBe(true);
  expect(manifest.items).toHaveLength(PICTURES);
  const byPath = new Map(query(projectDir, 'SELECT path, sha256 FROM image') as [string, string][]);
  for (const item of manifest.items) {
    const tris = truth[byPath.get(item.path)!]!;
    expect(item.objects).toHaveLength(2);
    for (const o of item.objects) {
      expect(o.label).toBe(0);
      expect(
        tris.some((t) => samePoints(o.polygon ?? [], t, 4)),
        `${item.path}: ${JSON.stringify(o)}`,
      ).toBe(true);
    }
  }
  const splits = manifest.items.reduce<Record<string, number>>(
    (m, it) => ({ ...m, [it.split]: (m[it.split] ?? 0) + 1 }),
    {},
  );
  evidence['manifest'] = {
    items: manifest.items.length,
    objects: PICTURES * 2,
    splits,
    config: manifest.config,
  };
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

  // 7. Evaluation of that run on its Test pictures, with Mask IoU
  await page.getByTestId('training-see-results').click();
  await expect(page.getByTestId('evaluation-kpis')).toContainText('Mask IoU', { timeout: 30_000 });
  await expect(page.getByTestId('evaluation-per-class')).toContainText('part');
  const evaluation = JSON.parse(readFileSync(path.join(runDir, 'evaluation.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  expect(evaluation['iou_kind']).toBe('mask');
  expect(evaluation['objects']).toBe((splits['test'] ?? 0) * 2);
  // B-10: Dice from the real masks and the Detection-style confusion matrix
  const dice = evaluation['dice'] as number | null;
  expect(dice === null || (dice >= 0 && dice <= 1)).toBe(true);
  await expect(page.getByTestId('evaluation-dice')).toContainText(
    dice === null ? '—' : `${(dice * 100).toFixed(1)}%`,
  );
  evidence['b10'] = {
    dice,
    matched_dice: evaluation['matched_dice'],
    confusion_matrix: await checkConfusion(page, evaluation),
  };
  evidence['evaluation'] = Object.fromEntries(
    ['map50', 'map', 'precision', 'recall', 'f1', 'mean_iou', 'iou_kind', 'objects'].map((k) => [
      k,
      evaluation[k],
    ]),
  );
  await page.screenshot({ path: path.join(SHOTS, 'segmentation-evaluation.png'), fullPage: true });

  // 8. Native export (checked before / after by the engine) on disk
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
  expect(native.task).toBe('instance-segmentation');
  expect(native.classes.map((c) => c.name)).toEqual(['part']);
  evidence['export'] = { name: exports[0], files: readdirSync(exportDir) };

  // 9-10. Reload the exported model on a new picture with two objects: Class, score, box and the model's mask each
  const check = makePictures(path.join(work, 'check'), 1, 99);
  const tris = Object.values(check)[0]!;
  await answerDialog(app, [path.join(work, 'check', 'part-0.png')]);
  await page.getByRole('button', { name: 'ทดสอบกับรูปภาพ' }).click();
  const items = page.getByTestId('export-detections').locator('li');
  await expect(items.first()).toContainText('part', { timeout: 180_000 });
  const texts = await items.allTextContents();
  await expect(page.getByTestId('export-preview-masks')).toBeAttached({ timeout: 15_000 });
  const engine = enginePredict(exportDir, path.join(work, 'check', 'part-0.png'));
  const dets = engine.detections.slice(0, 10); // the app shows the best 10
  // the app lists what the engine answered: Class, score and box, in the same order
  expect(texts).toHaveLength(dets.length);
  dets.forEach((d, i) => {
    expect(texts[i]).toContain(d.name);
    expect(texts[i]).toContain(`[${d.box.map((v) => Math.round(v)).join(', ')}] px`);
  });
  // every result of an Instance Segmentation model carries the model's own mask, in the picture's pixels
  const withMask = dets.filter((d) => d.mask);
  expect(withMask.length, JSON.stringify(texts)).toBeGreaterThanOrEqual(2);
  for (const d of withMask) expect(d.mask!.size).toEqual([H, W]);
  // the screen shows exactly those masks, each in its result's colour (a later mask is drawn over an earlier one)
  const want = new Array<number>(W * H).fill(-1);
  dets.forEach((d, i) => {
    if (!d.mask) return;
    decode(d.mask).forEach((on, p) => {
      if (on) want[p] = i;
    });
  });
  const shown = await maskIndexOnScreen(page);
  expect(shown).toHaveLength(W * H);
  const agree = shown.filter((v, p) => v === want[p]).length / (W * H);
  const lit = want.filter((v) => v >= 0).length;
  expect(agree, `screen vs engine masks: ${String(agree)}`).toBeGreaterThan(0.995);
  // each object is found by a mask of the model that covers its shape (IoU > 0.5), not the object's box
  const fit = tris.map((t) => {
    let best = { iou: 0, fill: 0, result: -1 };
    dets.forEach((d, i) => {
      if (!d.mask) return;
      const bits = decode(d.mask);
      let inter = 0;
      let truth = 0;
      let area = 0;
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const on = bits[y * W + x] === 1;
          const inside = inTriangle(t, x + 0.5, y + 0.5);
          if (on) area++;
          if (inside) truth++;
          if (on && inside) inter++;
        }
      const iou = inter / (area + truth - inter);
      if (iou > best.iou) best = { iou, fill: area / Math.max(1, d.box[2]! * d.box[3]!), result: i };
    });
    return best;
  });
  evidence['inference'] = {
    results: texts.map((t) => t.trim()),
    objects: tris,
    masks: withMask.length,
    maskPixels: lit,
    screenAgreement: agree,
    objectFit: fit,
  };
  for (const f of fit) {
    expect(f.iou, JSON.stringify(fit)).toBeGreaterThan(0.5);
    expect(f.fill, JSON.stringify(fit)).toBeLessThan(0.8); // a triangle fills about half of its box
  }
  expect(fit[0]!.result).not.toBe(fit[1]!.result);
  await page.screenshot({ path: path.join(SHOTS, 'segmentation-export-test.png'), fullPage: true });

  // The masks stay on the picture when the window is resized and zoomed
  const placed: Record<string, unknown> = { start: await maskOnPicture(page) };
  const same = (r: { img: number[]; mask: number[] }) => r.img.every((v, i) => Math.abs(v - r.mask[i]!) <= 1);
  expect(same(placed['start'] as { img: number[]; mask: number[] })).toBe(true);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.setSize(900, 700);
  });
  await expect.poll(async () => same(await maskOnPicture(page)), { timeout: 10_000 }).toBe(true);
  placed['resized'] = await maskOnPicture(page);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1.5);
  });
  await expect.poll(async () => same(await maskOnPicture(page)), { timeout: 10_000 }).toBe(true);
  placed['zoomed'] = await maskOnPicture(page);
  expect((placed['zoomed'] as { img: number[] }).img).not.toEqual((placed['start'] as { img: number[] }).img);
  evidence['placement'] = placed;
  await page.screenshot({ path: path.join(SHOTS, 'segmentation-export-zoomed.png'), fullPage: true });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1);
  });
  writeFileSync(path.join(SHOTS, 'segmentation-pipeline.json'), JSON.stringify(evidence, null, 2));
  passed = true;
});
