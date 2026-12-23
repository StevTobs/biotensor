/**
 * B-12 "Fit" in the annotation editor, real app: after the button the whole picture is on screen, between the
 * editor's toolbar and the status bar, with its aspect ratio, for a landscape, a portrait and a very large picture;
 * it stays so after the window is made smaller and when moving to the next picture; a box drawn at that zoom is
 * stored in picture pixels. Pictures are synthetic (sample data only).
 */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

let server: LicenseServer;
let profile: string;
let work: string;
let app: ElectronApplication | undefined;

// name -> [width, height]; imported in this order (file names sort the same way)
const PICTURES: [string, number, number][] = [
  ['a-landscape.png', 1600, 600],
  ['b-portrait.png', 500, 1500],
  ['c-large.png', 6000, 4000],
];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18095);
  profile = newProfile();
  work = newProfile();
  const script = [
    'import json, sys',
    'from pathlib import Path',
    'from PIL import Image, ImageDraw',
    'out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)',
    'for name, w, h in json.loads(sys.argv[2]):',
    '    im = Image.new("RGB", (w, h), (25, 35, 45)); d = ImageDraw.Draw(im)',
    '    d.rectangle([w // 4, h // 4, w // 2, h // 2], fill=(230, 160, 40))',
    '    d.rectangle([0, 0, w - 1, h - 1], outline=(255, 255, 255), width=max(2, w // 200))',
    '    im.save(out / name)',
  ].join('\n');
  const res = spawnSync(PYTHON, ['-c', script, path.join(work, 'pics'), JSON.stringify(PICTURES)], {
    encoding: 'utf8',
  });
  expect(res.status, res.stderr).toBe(0);
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server.stop();
  for (const d of [profile, work])
    if (d) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

interface Layout {
  img: { x: number; y: number; w: number; h: number };
  natural: { w: number; h: number };
  areaTop: number;
  areaBottom: number;
  statusTop: number;
  toolbarTop: number;
  vpScroll: { h: number; ch: number; w: number; cw: number };
}

async function layout(page: Page): Promise<Layout> {
  return page.evaluate(() => {
    const img = document.querySelector<HTMLImageElement>('.shape__canvas img')!;
    const r = img.getBoundingClientRect();
    const main = document.querySelector<HTMLElement>('.shell__main')!;
    const mr = main.getBoundingClientRect();
    const status =
      document.querySelector('.shell__status')?.getBoundingClientRect().top ?? window.innerHeight;
    const vp = document.querySelector<HTMLElement>('[data-testid="shape-viewport"]')!;
    return {
      img: { x: r.x, y: r.y, w: r.width, h: r.height },
      natural: { w: img.naturalWidth, h: img.naturalHeight },
      areaTop: mr.top,
      areaBottom: mr.top + main.clientHeight,
      statusTop: status,
      toolbarTop: document.querySelector('[data-testid="zoom-fit"]')!.getBoundingClientRect().top,
      vpScroll: { h: vp.scrollHeight, ch: vp.clientHeight, w: vp.scrollWidth, cw: vp.clientWidth },
    };
  });
}

function expectWholePicture(l: Layout, what: string): void {
  expect(l.natural.w, what).toBeGreaterThan(0);
  expect(l.img.y, `${what}: top under the page area`).toBeGreaterThanOrEqual(l.areaTop - 1);
  expect(l.img.y + l.img.h, `${what}: bottom above the page area end`).toBeLessThanOrEqual(l.areaBottom + 1);
  expect(l.img.y + l.img.h, `${what}: bottom above the status bar`).toBeLessThanOrEqual(l.statusTop + 1);
  expect(l.toolbarTop, `${what}: toolbar visible`).toBeGreaterThanOrEqual(l.areaTop - 1);
  // nothing to scroll inside the editor: the whole picture is shown
  expect(l.vpScroll.h, `${what}: no vertical scroll`).toBeLessThanOrEqual(l.vpScroll.ch + 1);
  expect(l.vpScroll.w, `${what}: no horizontal scroll`).toBeLessThanOrEqual(l.vpScroll.cw + 1);
  expect(l.img.w / l.img.h, `${what}: aspect ratio`).toBeCloseTo(l.natural.w / l.natural.h, 1);
}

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

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

test('Fit shows the whole picture for landscape, portrait and large pictures, after resizing too', async () => {
  test.setTimeout(300_000);
  app = await launch(profile, server.configPath);
  const page = await mainWindow(app);
  await activate(page, 'sample1@example.com', server.password);
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('Fit ตัวอย่าง');
  await page.getByTestId('project-task-detection').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('Fit ตัวอย่าง', { timeout: 30_000 });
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
  await page.evaluate(() => {
    window.location.hash = '#/annotation';
  });
  await expect(page.getByTestId('shape-surface')).toBeVisible({ timeout: 30_000 });

  let id = await shownImage(page);
  // 100% (the default) of a landscape picture fits the width; the portrait one is taller than the window
  await page.getByTestId('zoom-fit').click();
  await settle(page);
  expectWholePicture(await layout(page), 'landscape');
  await expect(page.getByTestId('zoom-fit')).toHaveAttribute('aria-pressed', 'true');

  // a box drawn at the fitted zoom is stored in picture pixels
  const l = await layout(page);
  const at = (px: number, py: number): [number, number] => [
    l.img.x + (l.img.w * px) / l.natural.w,
    l.img.y + (l.img.h * py) / l.natural.h,
  ];
  await page.getByTestId('tool-box').click();
  await page.mouse.move(...at(400, 150));
  await page.mouse.down();
  await page.mouse.move(...at(600, 250), { steps: 4 });
  await page.mouse.move(...at(800, 300), { steps: 4 });
  await page.mouse.up();
  await expect(page.getByTestId('shape-save-status')).toHaveText('บันทึกแล้ว', { timeout: 15_000 });
  const saved = await page.evaluate(
    async (imageId) => window.forge!.work.call('annotation.shapes', { image_id: imageId }),
    id,
  );
  expect(saved.ok).toBe(true);
  const box = saved.ok ? (saved.value.shapes[0]?.box ?? []) : [];
  const tol = (l.natural.w / l.img.w) * 3; // three screen pixels
  for (const [got, want] of box.map((v, i) => [v, [400, 150, 400, 150][i]!] as const))
    expect(Math.abs(got - want), JSON.stringify(box)).toBeLessThanOrEqual(tol);

  // next pictures: Fit stays on and follows the new shape
  for (const what of ['portrait', 'large']) {
    await page.getByTestId('annotation-stage').focus();
    await page.keyboard.press('ArrowRight');
    id = await shownImage(page, id);
    await settle(page);
    expectWholePicture(await layout(page), what);
  }
  await page.screenshot({ path: path.join(SHOTS, 'b12-fit-large.png') });

  // a smaller window: the picture is fitted again
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.setSize(1000, 640);
  });
  await page.waitForFunction(() => window.innerHeight < 700);
  await page.waitForTimeout(300);
  await settle(page);
  expectWholePicture(await layout(page), 'large, small window');
  await page.getByTestId('annotation-stage').focus();
  await page.keyboard.press('ArrowLeft');
  await shownImage(page, id);
  await settle(page);
  expectWholePicture(await layout(page), 'portrait, small window');
  await page.screenshot({ path: path.join(SHOTS, 'b12-fit-portrait-small.png') });

  // zooming by hand leaves Fit
  await page.getByRole('button', { name: '+', exact: true }).click();
  await expect(page.getByTestId('zoom-fit')).toHaveAttribute('aria-pressed', 'false');
});
