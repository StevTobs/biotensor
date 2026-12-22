/**
 * BT-04.04 Detection annotation end to end: real app, engine host and Project. Sample pictures made in the test are
 * imported, a box is drawn with the mouse, auto-saved to project.db, undone and redone, and copied to the next picture.
 */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { APP_DIR, SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { startLicenseServer, type LicenseServer } from './support/license-server';

const HOST_PY = path.resolve(APP_DIR, '..', 'host', '.venv', 'Scripts', 'python.exe');

let server: LicenseServer;
let profile: string;
let work: string;
let app: ElectronApplication | undefined;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18099);
  profile = newProfile();
  work = newProfile();
  const script = [
    'import sys, pathlib',
    'from PIL import Image, ImageDraw',
    'out = pathlib.Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)',
    'for i in range(3):',
    '    im = Image.new("RGB", (320, 240), (30, 40, 60)); d = ImageDraw.Draw(im)',
    '    d.rectangle([60 + 10 * i, 50, 180 + 10 * i, 170], fill=(220, 120, 60))',
    '    im.save(out / f"sample-{i}.png")',
  ].join('\n');
  const res = spawnSync(HOST_PY, ['-c', script, path.join(work, 'images')], { encoding: 'utf8' });
  expect(res.status, res.stderr).toBe(0);
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server.stop();
  for (const dir of [profile, work]) if (dir) rmSync(dir, { recursive: true, force: true });
});

function shapesIn(projectDir: string): string {
  const script = [
    'import sqlite3, sys, json',
    'c = sqlite3.connect(sys.argv[1])',
    'print(json.dumps(c.execute("SELECT image_id, kind, geometry FROM annotation WHERE kind != \'label\' ORDER BY id").fetchall()))',
  ].join('\n');
  const res = spawnSync(HOST_PY, ['-c', script, path.join(projectDir, 'project.db')], { encoding: 'utf8' });
  return res.stdout.trim();
}

test('draw, auto-save, undo / redo and copy a box in the real app', async () => {
  test.setTimeout(300_000);
  app = await launch(profile, server.configPath);
  const page = await mainWindow(app);
  await activate(page, 'sample1@example.com', server.password);
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('Box ตัวอย่าง');
  await page.getByTestId('project-task-detection').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('Box ตัวอย่าง', { timeout: 30_000 });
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
    path.join(work, 'images'),
  );
  await page.getByTestId('dataset-import-folder').click();
  await expect(page.getByTestId('dataset-import-status')).toContainText('เสร็จ', { timeout: 60_000 });
  await page.getByTestId('dataset-new-class').fill('ชิ้นงาน');
  await page.getByTestId('dataset-add-class').click();

  await page.evaluate(() => {
    window.location.hash = '#/annotation';
  });
  const svg = page.getByTestId('shape-surface');
  await expect(svg).toBeVisible({ timeout: 30_000 });
  await page.waitForFunction(() => {
    const img = document.querySelector('.shape__canvas img');
    return img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0;
  });
  const box = await svg.boundingBox();
  if (!box) throw new Error('no drawing surface');
  // Drag from (25%, 25%) to (75%, 75%) of the picture.
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5, { steps: 5 });
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.75, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId('shape-box')).toHaveCount(1);
  await expect(page.getByTestId('shape-save-status')).toHaveText('บันทึกแล้ว', { timeout: 10_000 });
  await expect.poll(() => shapesIn(projectDir), { timeout: 10_000 }).toContain('"box"');
  const saved = JSON.parse(shapesIn(projectDir)) as [number, string, string][];
  const [x, y, w, h] = JSON.parse(saved[0]![2]) as number[];
  expect(Math.abs(x! - 80)).toBeLessThan(4);
  expect(Math.abs(y! - 60)).toBeLessThan(4);
  expect(Math.abs(w! - 160)).toBeLessThan(6);
  expect(Math.abs(h! - 120)).toBeLessThan(6);

  // Undo removes it from the picture and the Project; redo brings it back.
  await page.getByTestId('annotation-stage').focus();
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('shape-box')).toHaveCount(0);
  await expect.poll(() => shapesIn(projectDir), { timeout: 10_000 }).toBe('[]');
  await page.keyboard.press('Control+y');
  await expect(page.getByTestId('shape-box')).toHaveCount(1);
  await expect.poll(() => shapesIn(projectDir), { timeout: 10_000 }).toContain('"box"');

  // Select the box and drag its bottom-right handle out to (90%, 90%): the bigger box is saved.
  await page.getByTestId('tool-select').click();
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await expect(page.getByTestId('handle-se')).toBeVisible();
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.75);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.9, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(
      () => {
        const rows = JSON.parse(shapesIn(projectDir)) as [number, string, string][];
        return (JSON.parse(rows[0]?.[2] ?? '[]') as number[]).map(Math.round);
      },
      { timeout: 10_000 },
    )
    .toEqual([80, 60, 208, 156]);
  // and drag it from the inside to move it 10% to the left
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(
      () => {
        const rows = JSON.parse(shapesIn(projectDir)) as [number, string, string][];
        return (JSON.parse(rows[0]?.[2] ?? '[]') as number[]).map(Math.round);
      },
      { timeout: 10_000 },
    )
    .toEqual([48, 60, 208, 156]);
  await page.screenshot({ path: path.join(SHOTS, 'annotation-box-edit.png'), fullPage: true });
  await page.getByTestId('tool-box').click();
  await page.keyboard.press('Escape');

  // Next picture: copy from the previous one.
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('shape-box')).toHaveCount(0);
  await page.getByTestId('copy-previous').click();
  await expect(page.getByTestId('shape-box')).toHaveCount(1);
  await expect
    .poll(() => (JSON.parse(shapesIn(projectDir)) as unknown[]).length, { timeout: 10_000 })
    .toBe(2);
  await page.getByTestId('annotation-quality').click();
  await expect(page.getByTestId('annotation-quality-result')).toContainText('1');
  await page.screenshot({ path: path.join(SHOTS, 'annotation-shapes.png'), fullPage: true });

  // Polygon on a Detection Project (trained as its bounding box): it must be saved, not fail every auto save.
  await page.getByTestId('tool-polygon').click();
  for (const [fx, fy] of [
    [0.6, 0.2],
    [0.85, 0.25],
    [0.75, 0.5],
  ] as const) {
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  }
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('shape-save-status')).toHaveText('บันทึกแล้ว', { timeout: 10_000 });
  await expect.poll(() => shapesIn(projectDir), { timeout: 10_000 }).toContain('"polygon"');
  // Next picture and back: the polygon is still there and nothing waits to be saved.
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('shape-save-status')).toHaveText('บันทึกแล้ว', { timeout: 10_000 });
  expect((JSON.parse(shapesIn(projectDir)) as [number, string, string][]).map((r) => r[1])).toEqual([
    'box',
    'box',
    'polygon',
  ]);
  await page.screenshot({ path: path.join(SHOTS, 'annotation-detection-polygon.png'), fullPage: true });

  // BT-04.04.13 Smart Select on a Segmentation Project: drag a box around the orange block, the engine host
  // cuts it out (GrabCut) and the mask is saved in the Project.
  await page.evaluate(() => {
    window.location.hash = '#/home';
  });
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('Mask ตัวอย่าง');
  await page.getByTestId('project-task-instance-segmentation').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('Mask ตัวอย่าง', { timeout: 30_000 });
  const segDir = await page.evaluate(async () => {
    const res = await window.forge?.project.current();
    return res?.ok && res.value ? res.value.path : '';
  });
  await page.evaluate(() => {
    window.location.hash = '#/dataset';
  });
  await page.getByTestId('dataset-import-folder').click();
  await expect(page.getByTestId('dataset-import-status')).toContainText('เสร็จ', { timeout: 60_000 });
  await page.getByTestId('dataset-new-class').fill('ชิ้นงาน');
  await page.getByTestId('dataset-add-class').click();
  await page.evaluate(() => {
    window.location.hash = '#/annotation';
  });
  await expect(svg).toBeVisible({ timeout: 30_000 });
  await page.waitForFunction(() => {
    const img = document.querySelector('.shape__canvas img');
    return img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0;
  });
  await page.getByTestId('tool-smart').click();
  const sbox = await svg.boundingBox();
  if (!sbox) throw new Error('no drawing surface');
  // The block is at x 60–180, y 50–170 of 320×240: drag from (40, 30) to (200, 190).
  await page.mouse.move(sbox.x + (sbox.width * 40) / 320, sbox.y + (sbox.height * 30) / 240);
  await page.mouse.down();
  await page.mouse.move(sbox.x + (sbox.width * 200) / 320, sbox.y + (sbox.height * 190) / 240, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId('smart-box')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('shape-save-status')).toHaveText('บันทึกแล้ว', { timeout: 10_000 });
  await expect.poll(() => shapesIn(segDir), { timeout: 10_000 }).toContain('"mask"');
  await page.screenshot({ path: path.join(SHOTS, 'annotation-smart-select.png'), fullPage: true });
});
