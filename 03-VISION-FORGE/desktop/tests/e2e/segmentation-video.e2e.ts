/**
 * Segmentation masks in the video test and the live camera test, real app: real Electron, engine host, local
 * License Server and the real AI engine. A Segmentation model is trained (shortest preset) on synthetic pictures and
 * exported; then
 *  - a synthetic video the app cannot play (AVI): the frame player shows, for each tested frame, the masks of the
 *    job's own result (read back from the screen pixel by pixel), on the frame, for every object, and each mask
 *    covers its moving object, not its box;
 *  - a synthetic video the app plays (WebM, when this machine's OpenCV writes one the app accepts): the masks follow
 *    the video and stay on it after the window is resized;
 *  - the camera test with Chromium's fake camera fed from a synthetic video file (no camera hardware is used or
 *    claimed): the captured frame gets the model's masks.
 * Pictures and videos are synthetic (orange triangles on a dark background, sample data only).
 * Skipped when the AI engine venv or the test weights (BT_TEST_WEIGHTS_DIR) are not installed on this machine.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { Rle, VideoTestResult } from '../../shared/ipc';
import { APP_DIR, SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

const ENGINE_PY = path.resolve(APP_DIR, '..', 'engine', '.venv', 'Scripts', 'python.exe');
const WEIGHT = 'mobilenet_v3_large-5c1a4163.pth';
const WEIGHTS_DIR = process.env['BT_TEST_WEIGHTS_DIR'] ?? '';
const WEIGHTS_SRC = WEIGHTS_DIR ? path.join(WEIGHTS_DIR, WEIGHT) : '';
const READY = existsSync(ENGINE_PY) && existsSync(WEIGHTS_SRC);
const W = 320;
const H = 240;
const PICTURES = 20;
const FRAMES = 10;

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
type Tri = [Pt, Pt, Pt];

let server: LicenseServer;
let profile: string;
let work: string;
let app: ElectronApplication | undefined;
let passed = false;

test.describe.configure({ mode: 'serial' });
test.skip(!READY, 'AI engine venv or test weights (BT_TEST_WEIGHTS_DIR) not installed');

function py(script: string, args: string[]): string {
  const res = spawnSync(PYTHON, ['-c', script, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  expect(res.status, res.stderr).toBe(0);
  return res.stdout;
}

/** Synthetic pictures with two orange triangles each (as in the B-11 test); returns sha256 -> the triangles. */
function makePictures(folder: string): Record<string, Tri[]> {
  const script = [
    'import hashlib, json, random, sys',
    'from pathlib import Path',
    'from PIL import Image, ImageDraw',
    'out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)',
    'rnd = random.Random(5); tris = {}',
    `for i in range(${String(PICTURES)}):`,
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
  return JSON.parse(py(script, [folder])) as Record<string, Tri[]>;
}

/**
 * The test videos: FRAMES frames, two triangles moving right 6 px a frame; AVI (MJPG), WebM (VP8) and a Y4M file
 * for the fake camera (the first frame only). Returns the triangles per frame and whether the WebM was written.
 */
function makeVideos(folder: string): { tris: Tri[][]; webm: boolean } {
  const script = [
    'import json, sys',
    'from pathlib import Path',
    'import cv2, numpy as np',
    'from PIL import Image, ImageDraw',
    'out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)',
    `W, H, N = ${String(W)}, ${String(H)}, ${String(FRAMES)}`,
    'frames, tris = [], []',
    'for i in range(N):',
    '    im = Image.new("RGB", (W, H), (30, 38, 46)); d = ImageDraw.Draw(im); pic = []',
    '    for x, y, w, h in ((30 + 6 * i, 40, 100, 90), (190 + 3 * i, 110, 90, 100)):',
    '        t = [[x + w // 2, y], [x + w, y + h], [x, y + h]]',
    '        d.polygon([tuple(p) for p in t], fill=(230, 120, 40)); pic.append(t)',
    '    frames.append(np.array(im)); tris.append(pic)',
    'def write(name, cc):',
    '    v = cv2.VideoWriter(str(out / name), cv2.VideoWriter_fourcc(*cc), 10, (W, H))',
    '    if not v.isOpened(): return False',
    '    for f in frames: v.write(cv2.cvtColor(f, cv2.COLOR_RGB2BGR))',
    '    v.release(); return (out / name).stat().st_size > 0',
    'assert write("moving.avi", "MJPG")',
    'webm = write("moving.webm", "VP80")',
    // Y4M 4:2:0 (BT.601) of the first frame, repeated: Chromium's fake camera plays it in a loop
    'rgb = frames[0].astype(np.float32); r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]',
    'Y = (0.299 * r + 0.587 * g + 0.114 * b)',
    'U = (-0.169 * r - 0.331 * g + 0.5 * b + 128)',
    'V = (0.5 * r - 0.419 * g - 0.081 * b + 128)',
    'sub = lambda c: c.reshape(H // 2, 2, W // 2, 2).mean(axis=(1, 3))',
    'planes = [np.clip(p, 0, 255).astype(np.uint8).tobytes() for p in (Y, sub(U), sub(V))]',
    'with open(out / "camera.y4m", "wb") as f:',
    '    f.write(f"YUV4MPEG2 W{W} H{H} F10:1 Ip A1:1 C420jpeg\\n".encode())',
    '    for _ in range(10): f.write(b"FRAME\\n" + b"".join(planes))',
    'print(json.dumps({"tris": tris, "webm": webm}))',
  ].join('\n');
  return JSON.parse(py(script, [folder])) as { tris: Tri[][]; webm: boolean };
}

function query(projectDir: string, sql: string): unknown {
  const script = [
    'import json, sqlite3, sys',
    'c = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)',
    'print(json.dumps(c.execute(sys.argv[2]).fetchall()))',
  ].join('\n');
  return JSON.parse(py(script, [path.join(projectDir, 'project.db'), sql]));
}

async function call<T>(page: Page, method: string, params: object): Promise<T> {
  const res = await page.evaluate(async ([m, p]) => window.forge!.work.call(m as never, p as never), [
    method,
    params,
  ] as const);
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return (res as { ok: true; value: T }).value;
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

function iou(bits: Uint8Array, t: Tri): number {
  let inter = 0;
  let union = 0;
  for (let p = 0; p < W * H; p++) {
    const a = bits[p] === 1;
    const b = inTriangle(t, p % W, Math.floor(p / W));
    if (a && b) inter += 1;
    if (a || b) union += 1;
  }
  return union ? inter / union : 0;
}

/** Share of the mask's pixels that lie on one of the objects (a mask made from a box would be about 0.5 here:
 *  a triangle fills half its box). */
function onObjects(bits: Uint8Array, tris: Tri[]): number {
  let on = 0;
  let all = 0;
  for (let p = 0; p < W * H; p++) {
    if (bits[p] !== 1) continue;
    all += 1;
    if (tris.some((t) => inTriangle(t, p % W, Math.floor(p / W)))) on += 1;
  }
  return all ? on / all : 0;
}

/** The mask picture over the tested frame, read back: for every frame pixel the result it shows (by colour) or -1. */
async function maskIndexOnScreen(page: Page, sel: string): Promise<number[]> {
  return page.evaluate(
    async ([selector, colors]) => {
      const href = document.querySelector(selector)?.getAttribute('href') ?? '';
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
    },
    [sel, COLORS] as const,
  );
}

/** Screen rectangle of an element, rounded to 0.1 px. */
async function rect(page: Page, sel: string): Promise<number[]> {
  return page.evaluate((s) => {
    const b = document.querySelector(s)!.getBoundingClientRect();
    return [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 10) / 10);
  }, sel);
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18101);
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
      if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  if (!passed) console.log(`kept for inspection: ${profile} ${work}`);
});

test('segmentation masks in the video test and the camera test, real model', async () => {
  test.setTimeout(1_800_000);
  const truth = makePictures(path.join(work, 'pictures'));
  const videos = makeVideos(path.join(work, 'videos'));
  const evidence: Record<string, unknown> = { webmWritten: videos.webm };
  app = await launch(profile, server.configPath, {}, [
    '--use-fake-device-for-media-stream',
    `--use-file-for-fake-video-capture=${path.join(work, 'videos', 'camera.y4m')}`,
  ]);
  const page = await mainWindow(app);
  await activate(page, 'sample1@example.com', server.password);

  // Segmentation Project, pictures, one Class, a polygon per triangle (drawing by mouse is covered by B-11)
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('Video mask ตัวอย่าง');
  await page.getByTestId('project-task-instance-segmentation').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('Video mask', { timeout: 30_000 });
  const projectDir = await page.evaluate(async () => {
    const res = await window.forge?.project.current();
    return res?.ok && res.value ? res.value.path : '';
  });
  expect(projectDir).not.toBe('');
  await go(page, 'dataset');
  await answerDialog(app, [path.join(work, 'pictures')]);
  await page.getByTestId('dataset-import-folder').click();
  await expect(page.getByTestId('dataset-import-status')).toContainText('เสร็จ', { timeout: 60_000 });
  const cls = await call<{ id: number }>(page, 'class.create', { name: 'part' });
  for (const [id, sha] of query(projectDir, 'SELECT id, sha256 FROM image') as [number, string][])
    await call(page, 'annotation.saveShapes', {
      image_id: id,
      shapes: truth[sha]!.map((t) => ({ class_id: cls.id, kind: 'polygon', points: t })),
    });

  // Train (shortest preset) and export, through the app
  await go(page, 'training');
  await expect(page.getByTestId('training-device')).toBeVisible({ timeout: 120_000 });
  await page.getByRole('radiogroup', { name: 'ความยาวการ Train' }).getByText('เร็ว', { exact: true }).click();
  await page.getByTestId('training-start').click();
  await expect(page.getByTestId('training-see-results')).toBeVisible({ timeout: 1_500_000 });
  await go(page, 'export');
  await page.getByTestId('export-run').first().click();
  await expect(page.getByTestId('export-list').locator('li')).toHaveCount(1, { timeout: 300_000 });

  // 1. AVI (not playable in the app): the frame player with the job's masks on every tested frame
  await answerDialog(app, [path.join(work, 'videos', 'moving.avi')]);
  await page.getByTestId('export-video-run').click();
  await expect(page.getByTestId('export-video-frames')).toBeVisible({ timeout: 300_000 });
  await page.getByTestId('export-video-play').click(); // pause: step through the frames by hand
  const jobId = await page.evaluate(
    () =>
      /bt-image:\/\/preview\/([^/]+)\//.exec(
        document.querySelector('[data-testid="export-video-frames"] img')?.getAttribute('src') ?? '',
      )?.[1] ?? '',
  );
  expect(jobId).not.toBe('');
  const job = await call<{ status: string; result: VideoTestResult }>(page, 'job.get', { id: jobId });
  expect(job.status).toBe('completed');
  const frames = job.result.frames;
  expect(frames.map((f) => f.frame)).toEqual([...Array(FRAMES).keys()]);
  const perFrame: unknown[] = [];
  let masked = 0;
  // back to the first frame
  while (!(await page.getByRole('button', { name: 'เฟรมก่อนหน้า' }).isDisabled()))
    await page.getByRole('button', { name: 'เฟรมก่อนหน้า' }).click();
  for (const [n, f] of frames.entries()) {
    await expect(page.getByTestId('export-video-position')).toContainText(
      `${String(n + 1)}/${String(FRAMES)}`,
    );
    await expect(page.locator('[data-testid="export-video-frames"] img')).toHaveAttribute(
      'src',
      `bt-image://preview/${jobId}/${String(f.index)}`,
    );
    const objs = (f.objects ?? []).slice(0, 10);
    const withMask = objs.filter((o) => o.mask);
    if (withMask.length === 0) {
      perFrame.push({ frame: f.frame, objects: objs.length, masks: 0 });
      if (n + 1 < FRAMES) await page.getByRole('button', { name: 'เฟรมถัดไป' }).click();
      continue;
    }
    masked += 1;
    for (const o of withMask) expect(o.mask!.size).toEqual([H, W]);
    const sel = '[data-testid="export-video-masks"]';
    await expect(page.locator(sel)).toHaveAttribute('data-masks', String(withMask.length), {
      timeout: 10_000,
    });
    // the screen shows exactly the job's masks, each in its result's colour (a later mask over an earlier one)
    const want = new Array<number>(W * H).fill(-1);
    objs.forEach((o, i) => {
      if (o.mask) decode(o.mask).forEach((on, p) => (on ? (want[p] = i) : undefined));
    });
    const shown = await maskIndexOnScreen(page, sel);
    const agree = shown.filter((v, p) => v === want[p]).length / (W * H);
    expect(agree, `frame ${String(f.frame)}: screen vs job masks`).toBeGreaterThan(0.995);
    // the mask picture lies exactly on the frame picture
    const img = await rect(page, '[data-testid="export-video-frames"] img');
    const over = await rect(page, sel);
    expect(
      over.every((v, i) => Math.abs(v - img[i]!) <= 1),
      `${String(img)} vs ${String(over)}`,
    ).toBe(true);
    // every mask lies on this frame's moving objects (their shape, not their boxes); the model may also give a
    // second, partial mask of an object: it is shown as given
    const bits = withMask.map((o) => decode(o.mask!));
    const tris = videos.tris[f.frame]!;
    const on = bits.map((b) => onObjects(b, tris));
    for (const v of on)
      expect(v, `frame ${String(f.frame)}: mask pixels on the objects`).toBeGreaterThan(0.8);
    // which objects a mask found by their shape (IoU > 0.5)
    const best = tris.map((t) => Math.max(...bits.map((b) => iou(b, t))));
    perFrame.push({ frame: f.frame, objects: objs.length, masks: withMask.length, on, best, agree });
    if (n === 0) await page.screenshot({ path: path.join(SHOTS, 'seg-video-frame-masks.png') });
    if (n + 1 < FRAMES) await page.getByRole('button', { name: 'เฟรมถัดไป' }).click();
  }
  evidence['avi'] = perFrame;
  // the model finds both moving objects by their shape on at least half of the frames
  expect(masked).toBeGreaterThanOrEqual(FRAMES / 2);
  const both = perFrame.filter((p) => ((p as { best?: number[] }).best ?? []).every((v) => v > 0.5)).length;
  expect(both, JSON.stringify(perFrame)).toBeGreaterThanOrEqual(FRAMES / 2);

  // 2. WebM (played in the app): the masks follow the video and stay on it after a resize
  if (videos.webm) {
    await answerDialog(app, [path.join(work, 'videos', 'moving.webm')]);
    await page.getByTestId('export-video-run').click();
    const player = page.getByTestId('export-video-player');
    const frames2 = page.getByTestId('export-video-frames');
    await expect(frames2).toBeHidden({ timeout: 30_000 }); // the AVI result made way for the new test
    await expect(player.or(frames2)).toBeVisible({ timeout: 300_000 });
    await page.waitForTimeout(1500);
    if (await player.isVisible()) {
      const sel = '[data-testid="export-video-player"] [data-testid="export-video-masks"]';
      await expect(page.locator(sel)).toBeAttached({ timeout: 15_000 });
      const svgSel = '[data-testid="export-video-player"] svg';
      const video = await rect(page, '[data-testid="export-video-player"] video');
      const svg = await rect(page, svgSel);
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]!.setSize(1000, 700);
      });
      await page.waitForTimeout(800);
      const video2 = await rect(page, '[data-testid="export-video-player"] video');
      const svg2 = await rect(page, svgSel);
      evidence['webm'] = { played: true, video, svg, resized: { video: video2, svg: svg2 } };
      expect(
        svg2.every((v, i) => Math.abs(v - video2[i]!) <= 1),
        `${String(video2)} vs ${String(svg2)}`,
      ).toBe(true);
      await page.screenshot({ path: path.join(SHOTS, 'seg-video-playing-masks.png') });
    } else
      evidence['webm'] = { played: false, reason: 'the app could not play this WebM: frame player shown' };
  } else evidence['webm'] = { played: false, reason: 'OpenCV could not write a WebM here' };

  // 3. Camera test with Chromium's fake camera (synthetic file, no hardware): masks on the captured frame
  const camera = page.getByTestId('camera-test');
  await camera.scrollIntoViewIfNeeded();
  await page.getByTestId('camera-start').click();
  await expect(page.getByTestId('camera-capture')).toBeVisible({ timeout: 15_000 });
  await page.waitForFunction(
    () =>
      (document.querySelector<HTMLVideoElement>('[data-testid="camera-test"] video')?.videoWidth ?? 0) > 0,
    undefined,
    { timeout: 15_000 },
  );
  await page.getByTestId('camera-capture').click();
  await expect(page.getByTestId('camera-result')).toContainText('part', { timeout: 120_000 });
  const shot = page.locator('.export__camera-shot');
  await expect(shot).toHaveAttribute('data-masks', /[1-9]/, { timeout: 15_000 });
  // inside each triangle the frame is tinted by a mask colour; far from them it is the frame as captured
  const tint = await page.evaluate(
    ([tris]) => {
      const c = document.querySelector<HTMLCanvasElement>('.export__camera-shot')!;
      const ctx = c.getContext('2d')!;
      // the camera may scale the synthetic file: picture pixels -> canvas pixels
      const sx = c.width / 320;
      const sy = c.height / 240;
      const at = (x: number, y: number) =>
        Array.from(ctx.getImageData(Math.round(x * sx), Math.round(y * sy), 1, 1).data.slice(0, 3));
      const centre = (t: number[][]) => [
        Math.round((t[0]![0]! + t[1]![0]! + t[2]![0]!) / 3),
        Math.round((t[0]![1]! + t[1]![1]! + t[2]![1]!) / 3 + 10),
      ];
      return {
        size: [c.width, c.height],
        inside: tris.map((t) => at(...(centre(t) as [number, number]))),
        corner: at(5, 230),
      };
    },
    [videos.tris[0]!] as const,
  );
  evidence['camera'] = { masks: await shot.getAttribute('data-masks'), ...tint };
  expect(tint.size[0]! / tint.size[1]!).toBeCloseTo(W / H, 1);
  // the plain triangle is orange (230, 120, 40): a mask colour over it raises blue clearly
  expect(
    tint.inside.some((p) => p[2]! > 80),
    JSON.stringify(tint),
  ).toBe(true);
  expect(tint.corner[2]!, JSON.stringify(tint)).toBeLessThan(80);
  await shot.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, 'seg-camera-masks.png') });
  await page.getByTestId('camera-stop').click();

  console.log('SEG-VIDEO EVIDENCE', JSON.stringify(evidence));
  passed = true;
});
