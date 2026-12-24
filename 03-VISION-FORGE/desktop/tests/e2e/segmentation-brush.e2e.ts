/**
 * Segmentation brush / eraser data integrity, real app: strokes are saved to their own picture in picture pixels;
 * the eraser clears them; undo / redo restore them; choosing another tool with the mouse held finishes the stroke
 * as begun; the close guard asks while a stroke is going; a brush or eraser stroke still going when the picture
 * changes goes to no picture and the editor says so; strokes right after rapid navigation land on one picture only;
 * everything comes back the same after the app restarts and project.db passes integrity_check.
 * Every saved shape is read back from the real host. Pictures are synthetic (sample data only).
 */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Shape } from '../../shared/ipc';
import { SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

let server: LicenseServer;
let profile: string;
let work: string;
let app: ElectronApplication | undefined;

const W = 800;
const H = 600;
const COUNT = 6;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18102);
  profile = newProfile();
  work = newProfile();
  const script = [
    'import sys',
    'from pathlib import Path',
    'from PIL import Image, ImageDraw',
    'out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)',
    'w, h, n = int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])',
    'for i in range(n):',
    '    im = Image.new("RGB", (w, h), (25, 35, 45)); d = ImageDraw.Draw(im)',
    '    d.ellipse([80 + i * 80, 120, 260 + i * 80, 320], fill=(230, 160, 40))',
    '    im.save(out / f"p{i + 1}.png")',
  ].join('\n');
  const res = spawnSync(
    PYTHON,
    ['-c', script, path.join(work, 'pics'), String(W), String(H), String(COUNT)],
    { encoding: 'utf8' },
  );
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

async function shownImage(page: Page, notId = -1): Promise<number> {
  const handle = await page.waitForFunction(
    (prev) => {
      const img = document.querySelector('.shape__canvas img');
      if (!(img instanceof HTMLImageElement) || !img.complete || img.naturalWidth === 0) return null;
      if (document.querySelector('[data-testid="shape-loading"]')) return null;
      const id = Number(/bt-image:\/\/full\/(\d+)/.exec(img.getAttribute('src') ?? '')?.[1] ?? NaN);
      return Number.isNaN(id) || id === prev ? null : id;
    },
    notId,
    { timeout: 30_000 },
  );
  return (await handle.jsonValue()) as number;
}

async function screenAt(page: Page): Promise<(px: number, py: number) => [number, number]> {
  const r = await page.getByTestId('shape-surface').boundingBox();
  expect(r).not.toBeNull();
  return (px, py) => [r!.x + (r!.width * px) / W, r!.y + (r!.height * py) / H];
}

async function allShapes(page: Page, ids: number[]): Promise<Map<number, Shape[]>> {
  const out = new Map<number, Shape[]>();
  for (const id of ids)
    out.set(id, (await call<{ shapes: Shape[] }>(page, 'annotation.shapes', { image_id: id })).shapes);
  return out;
}

/** Row-major RLE, first run background (the host's format). */
function bits(s: Shape): Uint8Array {
  const [h, w] = s.mask!.size;
  const out = new Uint8Array(w * h);
  let pos = 0;
  let v = 0;
  for (const c of s.mask!.counts) {
    if (v) out.fill(1, pos, Math.min(pos + c, out.length));
    pos += c;
    v ^= 1;
  }
  return out;
}
const anyOn = (shapes: Shape[] | undefined, x: number, y: number): boolean =>
  (shapes ?? []).some((s) => s.kind === 'mask' && bits(s)[y * W + x] === 1);
/** Shapes without ids / times, to compare what a picture holds. */
const content = (shapes: Shape[] | undefined) =>
  JSON.stringify((shapes ?? []).map((s) => [s.kind, s.class_id, s.box ?? null, s.mask ?? null]));

const saved = async (page: Page) => {
  await expect(page.getByTestId('shape-save-status')).toHaveText('บันทึกแล้ว', { timeout: 15_000 });
};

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

async function stroke(page: Page, at: (x: number, y: number) => [number, number], pts: [number, number][]) {
  await page.mouse.move(...at(...pts[0]!));
  await page.mouse.down();
  for (const p of pts.slice(1)) await page.mouse.move(...at(...p), { steps: 6 });
  await page.mouse.up();
}

test('brush and eraser strokes are saved whole to their own picture and survive a restart', async () => {
  test.setTimeout(420_000);
  app = await launch(profile, server.configPath);
  let page = await mainWindow(app);
  await activate(page, 'sample1@example.com', server.password);
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('Brush ตัวอย่าง');
  await page.getByTestId('project-task-instance-segmentation').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('Brush', { timeout: 30_000 });
  const projectDir = await page.evaluate(async () => {
    const res = await window.forge?.project.current();
    return res?.ok && res.value ? res.value.path : '';
  });
  expect(projectDir).not.toBe('');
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
  await page.getByTestId('dataset-new-class').fill('part');
  await page.getByTestId('dataset-add-class').click();
  const list = await call<{ items: { id: number }[] }>(page, 'dataset.list', {
    offset: 0,
    limit: 100,
    filter: 'all',
  });
  const ids = list.items.map((it) => it.id);
  expect(ids).toHaveLength(COUNT);
  await page.evaluate(() => {
    window.location.hash = '#/annotation';
  });
  await expect(page.getByTestId('shape-surface')).toBeVisible({ timeout: 30_000 });
  const first = await shownImage(page);
  await page.getByTestId('zoom-fit').click(); // the whole picture on screen: every point drawn is on the picture
  let at = await screenAt(page);
  const stage = page.getByTestId('annotation-stage');

  // 1. brush stroke
  await page.getByTestId('tool-brush').click();
  await stroke(page, at, [
    [100, 100],
    [300, 100],
  ]);
  await saved(page);
  let shapes = await allShapes(page, ids);
  expect(shapes.get(first)!.map((s) => s.kind)).toEqual(['mask']);
  expect(anyOn(shapes.get(first), 200, 100) && anyOn(shapes.get(first), 110, 100)).toBe(true);
  expect(anyOn(shapes.get(first), 200, 200)).toBe(false);

  // 2. eraser across the middle of it
  await page.getByTestId('tool-eraser').click();
  await stroke(page, at, [
    [200, 70],
    [200, 130],
  ]);
  await saved(page);
  shapes = await allShapes(page, ids);
  expect(anyOn(shapes.get(first), 200, 100), 'erased').toBe(false);
  expect(anyOn(shapes.get(first), 120, 100) && anyOn(shapes.get(first), 280, 100), 'rest kept').toBe(true);

  // 3. undo / redo
  await stage.focus();
  await page.keyboard.press('Control+z');
  await saved(page);
  await expect.poll(async () => anyOn((await allShapes(page, [first])).get(first), 200, 100)).toBe(true);
  await page.keyboard.press('Control+y');
  await saved(page);
  await expect.poll(async () => anyOn((await allShapes(page, [first])).get(first), 200, 100)).toBe(false);

  // 4. another tool chosen with the mouse held: the stroke finishes as a brush stroke, no box
  await page.getByTestId('tool-brush').click();
  await stage.focus();
  await page.mouse.move(...at(100, 300));
  await page.mouse.down();
  await page.mouse.move(...at(200, 300), { steps: 6 });
  await page.keyboard.press('b');
  await page.mouse.move(...at(300, 300), { steps: 6 });
  await page.mouse.up();
  await saved(page);
  shapes = await allShapes(page, ids);
  console.log(
    'BRUSH step 4 row y=300:',
    [80, 100, 120, 150, 180, 200, 220, 250, 280, 290, 300, 320]
      .map((x) => `${String(x)}:${anyOn(shapes.get(first), x, 300) ? 1 : 0}`)
      .join(' '),
  );
  expect(
    shapes.get(first)!.every((s) => s.kind === 'mask'),
    'no box from the stroke',
  ).toBe(true);
  expect(anyOn(shapes.get(first), 150, 300) && anyOn(shapes.get(first), 290, 300)).toBe(true);

  // 5. the close guard asks while a stroke is going; going back keeps the stroke
  await page.getByTestId('tool-brush').click();
  await page.mouse.move(...at(100, 450));
  await page.mouse.down();
  await page.mouse.move(...at(250, 450), { steps: 6 });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close();
  });
  await expect(page.getByTestId('close-guard-drawing')).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: path.join(SHOTS, 'brush-close-guard.png') });
  await page.mouse.up();
  if (await page.getByTestId('close-guard-cancel').isVisible())
    await page.getByTestId('close-guard-cancel').click();
  await expect(page.getByTestId('close-guard')).toBeHidden();
  await saved(page);
  shapes = await allShapes(page, ids);
  const closeGuardKept = anyOn(shapes.get(first), 200, 450);
  console.log('BRUSH close guard: stroke kept after "go back" =', closeGuardKept);
  expect(app.windows().length).toBe(1);

  // 6. a brush stroke still going when the picture changes: on no picture, the editor says so
  const firstBefore = content(shapes.get(first));
  await page.getByTestId('tool-brush').click();
  await stage.focus();
  await page.mouse.move(...at(500, 100));
  await page.mouse.down();
  await page.mouse.move(...at(600, 100), { steps: 6 });
  await page.keyboard.press('ArrowRight');
  const second = await shownImage(page, first);
  at = await screenAt(page);
  await page.mouse.move(...at(700, 150), { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(1500);
  await saved(page);
  await expect(page.getByTestId('shape-dropped')).toContainText('ยังวาดค้าง');
  shapes = await allShapes(page, ids);
  expect(shapes.get(second), 'nothing on picture 2 from the stroke begun on picture 1').toEqual([]);
  expect(content(shapes.get(first)), 'picture 1 unchanged').toBe(firstBefore);

  // 7. an eraser stroke still going when the picture changes: neither picture changes
  await stroke(page, at, [
    [100, 100],
    [300, 100],
  ]);
  await saved(page);
  shapes = await allShapes(page, ids);
  const secondBefore = content(shapes.get(second));
  expect(anyOn(shapes.get(second), 200, 100)).toBe(true);
  await page.getByTestId('tool-eraser').click();
  await stage.focus();
  await page.mouse.move(...at(200, 80));
  await page.mouse.down();
  await page.mouse.move(...at(200, 120), { steps: 6 });
  await page.keyboard.press('ArrowLeft');
  expect(await shownImage(page, second)).toBe(first);
  at = await screenAt(page);
  await page.mouse.move(...at(120, 100), { steps: 6 }); // across picture 1's first stroke
  await page.mouse.up();
  await page.waitForTimeout(1500);
  await saved(page);
  shapes = await allShapes(page, ids);
  expect(content(shapes.get(second)), 'picture 2 unchanged').toBe(secondBefore);
  expect(content(shapes.get(first)), 'picture 1 unchanged').toBe(firstBefore);

  // 8. rapid navigation with a brush stroke right after every key press
  await page.getByTestId('tool-brush').click();
  await stage.focus();
  await page.keyboard.press('ArrowRight'); // back on picture 2
  await shownImage(page, first);
  for (let i = 0; i < 3; i += 1) {
    await page.keyboard.press('ArrowRight');
    at = await screenAt(page);
    await page.mouse.move(...at(400, 500));
    await page.mouse.down();
    await page.mouse.move(...at(600, 500), { steps: 3 });
    await page.mouse.up();
  }
  const last = await shownImage(page, second);
  await page.waitForTimeout(1500);
  await saved(page);
  shapes = await allShapes(page, ids);
  expect(ids.indexOf(last)).toBe(ids.indexOf(second) + 3);
  expect(content(shapes.get(first)), 'picture 1 unchanged').toBe(firstBefore);
  expect(content(shapes.get(second)), 'picture 2 unchanged').toBe(secondBefore);
  for (const id of ids.slice(ids.indexOf(second) + 1)) {
    const s = shapes.get(id) ?? [];
    expect(s.length, `picture ${String(id)}`).toBeLessThanOrEqual(1);
    // a stroke that landed is whole on that picture (both ends), never begun on one picture and ended on another
    if (s.length === 1) expect(anyOn(s, 410, 500) && anyOn(s, 590, 500), `picture ${String(id)}`).toBe(true);
  }
  await page.screenshot({ path: path.join(SHOTS, 'brush-after-rapid-navigation.png') });
  const before = await allShapes(page, ids);
  console.log(
    'BRUSH masks per picture',
    JSON.stringify(ids.map((id) => [id, (before.get(id) ?? []).length])),
  );

  // 9. restart: everything comes back the same; the database is intact
  await app.close();
  app = undefined;
  expect(sql(projectDir, 'PRAGMA integrity_check')).toEqual([['ok']]);
  app = await launch(profile, server.configPath);
  page = await mainWindow(app);
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, projectDir);
  await page.evaluate(() => {
    window.location.hash = '#/home';
  });
  const opened = await page
    .getByTestId('project-name')
    .textContent({ timeout: 5_000 })
    .catch(() => '');
  if (!opened?.includes('Brush')) {
    await page.getByTestId('home-open-project').click();
    await expect(page.getByTestId('home-project-name')).toHaveText(/Brush/, { timeout: 30_000 });
  }
  const after = await allShapes(page, ids);
  for (const id of ids)
    expect(content(after.get(id)), `picture ${String(id)} after restart`).toBe(content(before.get(id)));
  expect(closeGuardKept, 'the stroke under the close guard was kept').toBe(true);
});
