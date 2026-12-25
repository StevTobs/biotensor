/**
 * B-08 / L-1 in the real app: Professional features are refused for a Lite trial by the engine and by the main
 * process (camera, PDF report), not only hidden in the UI; a Professional licence keeps them.
 * Sample accounts and pictures only (synthetic license server, synthetic images).
 */
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

let server: LicenseServer;
let work: string;
const profiles: string[] = [];
const apps: ElectronApplication[] = [];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18105);
  work = newProfile();
  const script = [
    'import sys',
    'from pathlib import Path',
    'from PIL import Image, ImageDraw',
    'out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)',
    'for i in range(6):',
    '    im = Image.new("RGB", (96, 72), (20 + i * 10, 30, 40)); d = ImageDraw.Draw(im)',
    '    d.ellipse([20 + i * 4, 15, 60 + i * 4, 55], fill=(230, 160, 40)); im.save(out / f"p{i}.png")',
  ].join('\n');
  const res = spawnSync(PYTHON, ['-c', script, path.join(work, 'pics')], { encoding: 'utf8' });
  expect(res.status, res.stderr).toBe(0);
});

test.afterAll(async () => {
  for (const a of apps) await a.close().catch(() => {});
  await server.stop();
  for (const d of [...profiles, work])
    rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

async function start(email: string, kind?: 'trial'): Promise<{ app: ElectronApplication; page: Page }> {
  const profile = newProfile();
  profiles.push(profile);
  const app = await launch(profile, server.configPath, {}, ['--use-fake-device-for-media-stream']);
  apps.push(app);
  const page = await mainWindow(app);
  await activate(page, email, server.password, kind);
  if (kind === 'trial') {
    // L-3: the trial end date and days left exactly as the License Server issued them; no fixed day count
    await expect(page.getByTestId('home-license-expiry')).toContainText(/License หมดอายุ .+ \(อีก \d+ วัน\)/);
    expect(await page.locator('body').innerText()).not.toContain('90 วัน');
    await page.getByTestId('home-license-expiry').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, 'l3-trial-home-expiry.png') });
  }
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill('B-08 ตัวอย่าง');
  await page.getByTestId('project-task-classification').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText('B-08', { timeout: 30_000 });
  await page.evaluate(() => {
    window.location.hash = '#/dataset';
  });
  await app.evaluate(
    ({ dialog }, f) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
    },
    path.join(work, 'pics'),
  );
  await page.getByTestId('dataset-import-folder').click();
  await expect(page.getByTestId('dataset-import-status')).toContainText('เสร็จ', { timeout: 60_000 });
  return { app, page };
}

/** What the page gets when it asks for each feature directly (bypassing the UI). */
async function direct(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(async () => {
    const w = window.forge!.work;
    const frame =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const camera = await navigator.mediaDevices
      .getUserMedia({ video: true })
      .then((s) => {
        s.getTracks().forEach((t) => t.stop());
        return 'allowed';
      })
      .catch((e: unknown) => (e instanceof Error ? e.name : String(e)));
    return {
      analysis: await w.call('dataset.analysis', {}),
      qualityReport: await w.call('dataset.qualityReport', {}),
      versions: await w.call('dataset.versions', {}),
      freeze: await w.call('dataset.freeze', { name: 'v1' }),
      advanced: await w.call('train.start', { batch_size: 8 }),
      fromVersion: await w.call('train.start', { version_id: 1 }),
      frame: await w.predictFrame('Sample-model-20260101-000000', frame),
      pdf: await w.reportPdf(1),
      jobs: await w.call('job.list', {}),
      runningJobs: await w.call('job.list', { active: true }),
      camera,
    };
  });
}

const code = (r: unknown) => (r as { ok: boolean; error?: { code: string; feature?: string } }).error;

test('Lite trial is refused the Professional features at the engine; Professional keeps them', async () => {
  test.setTimeout(300_000);
  // --- Lite trial
  const lite = await start(await server.newAccount(), 'trial');
  await expect(lite.page.getByTestId('tools-quality-locked')).toBeVisible();
  await expect(lite.page.getByTestId('tools-versions-locked')).toBeVisible();
  await expect(lite.page.getByTestId('tools-quality')).toHaveCount(0);
  await lite.page.screenshot({ path: path.join(SHOTS, 'b08-lite-dataset-tools.png') });
  const l = await direct(lite.page);
  console.log('B08 lite', JSON.stringify(l));
  const want: Record<string, string> = {
    analysis: 'forge.dataset.quality_analysis',
    qualityReport: 'forge.dataset.quality_analysis',
    versions: 'forge.dataset.versioning',
    freeze: 'forge.dataset.versioning',
    advanced: 'forge.training.advanced_mode',
    fromVersion: 'forge.dataset.versioning',
    frame: 'forge.eval.live_camera',
    pdf: 'forge.eval.pdf_report',
    jobs: 'forge.app.background_jobs', // Task 3: the Background Job Manager list, refused by the engine host
  };
  for (const [k, feature] of Object.entries(want))
    expect(code(l[k]), k).toMatchObject({ code: 'BT-ENG-2006', feature });
  expect(l['camera'], 'camera permission').toBe('NotAllowedError');
  expect(l['runningJobs'], 'running jobs stay open to Lite').toMatchObject({ ok: true });
  await lite.page.getByTestId('status-jobs').click();
  await expect(lite.page.getByTestId('jobs-locked')).toBeVisible();
  await lite.page.screenshot({ path: path.join(SHOTS, 't3-lite-jobs-panel.png') });
  await lite.app.close();

  // --- Professional (sample organisation): the same calls are let through the licence
  const pro = await start('sample1@example.com');
  await expect(pro.page.getByTestId('tools-quality')).toBeVisible();
  await expect(pro.page.getByTestId('tools-freeze')).toBeVisible();
  const p = await direct(pro.page);
  console.log('B08 pro', JSON.stringify(p));
  expect(p['analysis']).toMatchObject({ ok: true });
  expect(p['qualityReport']).toMatchObject({ ok: true });
  expect(p['versions']).toMatchObject({ ok: true });
  expect(p['jobs']).toMatchObject({ ok: true });
  for (const k of ['freeze', 'advanced', 'fromVersion', 'frame', 'pdf'])
    expect(code(p[k])?.code, k).not.toBe('BT-ENG-2006'); // fails later for other reasons (no data / no model)
  expect(p['camera']).toBe('allowed');
  await pro.page.screenshot({ path: path.join(SHOTS, 'b08-pro-dataset-tools.png') });
});
