/**
 * B-13 input guard while a picture loads, real app: a box still being dragged when the picture changes (keyboard)
 * is not put on the next picture; drawing immediately after rapid navigation lands only on the picture on screen
 * and never on a picture that was skipped; once the picture is ready drawing works and is stored in picture pixels.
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
  server = await startLicenseServer(18100);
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
    '    d.rectangle([60 + i * 90, 100, 140 + i * 90, 300], fill=(230, 160, 40))',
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

/** The picture on screen once its pixels and shapes are there (no loading notice). */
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

/** Screen point of a picture pixel. */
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

const saved = async (page: Page) => {
  await expect(page.getByTestId('shape-save-status')).toHaveText('บันทึกแล้ว', { timeout: 15_000 });
};

test('drawing while a picture is loading never lands on the wrong picture', async () => {
  test.setTimeout(300_000);
  app = await launch(profile, server.configPath);
  const page = await mainWindow(app);
  await activate(page, 'sample1@example.com', server.password);
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('Loading guard ตัวอย่าง');
  await page.getByTestId('project-task-detection').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('Loading guard', { timeout: 30_000 });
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
  await page.getByTestId('tool-box').click();

  // 1. a normal box on picture 1
  const first = await shownImage(page);
  let at = await screenAt(page);
  await page.mouse.move(...at(100, 100));
  await page.mouse.down();
  await page.mouse.move(...at(200, 200), { steps: 4 });
  await page.mouse.up();
  await saved(page);

  // 2. a box still being dragged when the picture changes (keyboard): not put on picture 2, picture 1 unchanged
  await page.getByTestId('annotation-stage').focus();
  await page.mouse.move(...at(300, 300));
  await page.mouse.down();
  await page.mouse.move(...at(400, 400), { steps: 4 });
  await page.keyboard.press('ArrowRight');
  const second = await shownImage(page, first);
  at = await screenAt(page);
  await page.mouse.move(...at(500, 450), { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(1500); // longer than the 700 ms auto save
  await saved(page);
  let shapes = await allShapes(page, ids);
  expect(shapes.get(second), 'nothing on picture 2 from the drag begun on picture 1').toEqual([]);
  expect(shapes.get(first)).toHaveLength(1);
  await expect(page.getByTestId('shape-count')).toHaveText('0 รายการในรูปนี้');

  // 3. rapid navigation with an immediate drag after every key press
  await page.getByTestId('annotation-stage').focus();
  for (let i = 0; i < 3; i += 1) {
    await page.keyboard.press('ArrowRight');
    at = await screenAt(page);
    await page.mouse.move(...at(150, 150));
    await page.mouse.down();
    await page.mouse.move(...at(250, 250), { steps: 2 });
    await page.mouse.up();
  }
  const last = await shownImage(page, second);
  await page.waitForTimeout(1500);
  await saved(page);
  shapes = await allShapes(page, ids);
  const lastIndex = ids.indexOf(last);
  expect(lastIndex, 'three pictures further on').toBe(ids.indexOf(second) + 3);
  // each drag either landed whole on the picture shown at that moment (it was ready) or was refused while it
  // loaded: at most one box per picture, never a box begun on one picture and ended on another
  const landed = [...shapes.entries()].filter(([id]) => id !== first);
  for (const [id, s] of landed) {
    expect(s.length, `picture ${String(id)}`).toBeLessThanOrEqual(1);
    for (const one of s) expect(one.box, `picture ${String(id)}`).toEqual([150, 150, 100, 100]);
  }
  expect(shapes.get(first)).toHaveLength(1);
  expect(shapes.get(ids[COUNT - 1]!), 'the picture after the last one reached').toEqual([]);

  // 4. once the picture is ready drawing works and is stored in picture pixels on that picture only
  const before = shapes.get(last)?.length ?? 0;
  at = await screenAt(page);
  await page.mouse.move(...at(500, 300));
  await page.mouse.down();
  await page.mouse.move(...at(700, 500), { steps: 4 });
  await page.mouse.up();
  await saved(page);
  shapes = await allShapes(page, ids);
  expect(shapes.get(last)).toHaveLength(before + 1);
  const box = shapes.get(last)!.at(-1)!.box!;
  for (const [got, want] of box.map((v, i) => [v, [500, 300, 200, 200][i]!] as const))
    expect(Math.abs(got - want), JSON.stringify(box)).toBeLessThanOrEqual(3);
  await page.screenshot({ path: path.join(SHOTS, 'b13-after-rapid-navigation.png') });
  console.log(
    'B13 shapes per picture',
    JSON.stringify(ids.map((id) => [id, (shapes.get(id) ?? []).map((s) => s.box)])),
  );
});
