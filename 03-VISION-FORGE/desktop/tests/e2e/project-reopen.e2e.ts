/**
 * B-06 close a Project and open it again at once, in the real app: real Electron, engine host, local License
 * Server and AI engine, Projects in temporary folders.
 *
 * - rapid close / reopen, 10 times for each task (Classification, Detection, Segmentation)
 * - quit the app and start it again at once, then open the Project (where BT-ENG-9000 PermissionError was seen)
 * - reopen right after an annotation save, after training, after an export and while training is still stopping
 * - another program has a file open for a moment (as antivirus or backup tools do): license.dat while a Project
 *   opens, project.lock while it closes. Windows refuses to replace or delete a file another program has open.
 *
 * Every Project opened must be writable with its data intact, the database must pass integrity_check and the
 * host log must have no rpc_crash. Pictures are synthetic (sample data only).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { APP_DIR, SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

const ENGINE_PY = path.resolve(APP_DIR, '..', 'engine', '.venv', 'Scripts', 'python.exe');
const NOT_OPEN = 'ยังไม่ได้เปิด Project';

let server: LicenseServer;
let licensed: string; // activated profile, copied for each test
let work: string;
const apps: ElectronApplication[] = [];
const dirs: string[] = [];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18099);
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

async function start(profile: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await launch(profile, server.configPath);
  apps.push(app);
  return { app, page: await mainWindow(app) };
}

function profileCopy(): string {
  const p = newProfile(licensed);
  dirs.push(p);
  return p;
}

async function stop(app: ElectronApplication): Promise<void> {
  apps.splice(apps.indexOf(app), 1);
  await app.close();
}

/** The host log lines of a profile (every app start in it). */
function hostLog(profile: string): string[] {
  const dir = path.join(profile, 'logs');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.log'))
    .flatMap((f) => readFileSync(path.join(dir, f), 'utf8').split('\n'));
}

function crashes(profile: string): string[] {
  return hostLog(profile).filter((l) => l.includes('rpc_crash'));
}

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

function intact(projectDir: string): void {
  expect(sql(projectDir, 'PRAGMA integrity_check')).toEqual([['ok']]);
}

/** Pictures in two colours, 64x64; returns sha256 -> 'red' | 'blue'. */
function pictures(folder: string, count: number): Record<string, string> {
  const script = [
    'import hashlib, json, sys',
    'from pathlib import Path',
    'from PIL import Image',
    'out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True); kinds = {}',
    'for i in range(int(sys.argv[2])):',
    '    c = (200 + i, 30, 30) if i % 2 == 0 else (30, 30, 200 + i)',
    '    f = out / f"p{i}.png"; Image.new("RGB", (64, 64), c).save(f)',
    '    kinds[hashlib.sha256(f.read_bytes()).hexdigest()] = "red" if i % 2 == 0 else "blue"',
    'print(json.dumps(kinds))',
  ].join('\n');
  const res = spawnSync(PYTHON, ['-c', script, folder, String(count)], { encoding: 'utf8' });
  expect(res.status, res.stderr).toBe(0);
  return JSON.parse(res.stdout) as Record<string, string>;
}

/**
 * Another program opens `file` for reading for `seconds` (a plain open: it does not let others delete or
 * replace the file meanwhile, like many antivirus, backup and sync tools). Resolves once the file is open.
 */
async function holdOpen(file: string, seconds: number): Promise<{ released: Promise<void> }> {
  const code =
    'import sys,time\nf=open(sys.argv[1],"rb")\nprint("open",flush=True)\ntime.sleep(float(sys.argv[2]))';
  const p = spawn(PYTHON, ['-c', code, file, String(seconds)], {
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const done = new Promise<void>((resolve) => p.on('exit', () => resolve()));
  await new Promise<void>((resolve, reject) => {
    p.stdout.on('data', (d: Buffer) => {
      if (d.toString().includes('open')) resolve();
    });
    p.on('exit', (code) => reject(new Error(`holder ended (${String(code)})`)));
  });
  return { released: done };
}

async function go(page: Page, route: string): Promise<void> {
  await page.evaluate((r) => {
    window.location.hash = `#/${r}`;
  }, route);
}

async function answerFolder(app: ElectronApplication, folder: string): Promise<void> {
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
  }, folder);
}

async function create(page: Page, name: string, task: string): Promise<string> {
  await go(page, 'home');
  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill(name);
  await page.getByTestId(`project-task-${task}`).click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('project-name')).toContainText(name, { timeout: 30_000 });
  return page.evaluate(async () => {
    const res = await window.forge?.project.current();
    return res?.ok && res.value ? res.value.path : '';
  });
}

/** Opens `folder` from Home and checks it opened for editing. Returns the ms from click to open. */
async function reopen(app: ElectronApplication, page: Page, folder: string, name: string): Promise<number> {
  await go(page, 'home');
  await answerFolder(app, folder);
  const t0 = Date.now();
  await page.getByTestId('home-open-project').click();
  await expect(page.getByTestId('home-project-name')).toHaveText(name, { timeout: 30_000 });
  const ms = Date.now() - t0;
  await expect(page.getByTestId('home-project-error')).toHaveCount(0);
  await expect(page.getByTestId('home-project-read-only')).toHaveCount(0);
  const info = await page.evaluate(async () => {
    const res = await window.forge?.project.current();
    return res?.ok ? res.value : null;
  });
  expect(info?.read_only, JSON.stringify(info)).toBe(false);
  return ms;
}

async function closeFromHome(page: Page): Promise<void> {
  await go(page, 'home');
  await page.getByTestId('home-close-project').click();
  await expect(page.getByTestId('project-name')).toHaveText(NOT_OPEN);
}

async function call<T>(page: Page, method: string, params: Record<string, unknown>): Promise<T> {
  const res = await page.evaluate(async ([m, p]) => window.forge!.work.call(m as never, p as never), [
    method,
    params,
  ] as const);
  if (!res.ok) throw new Error(`${method}: ${JSON.stringify(res.error)}`);
  const value: unknown = res.value;
  return value as T;
}

async function waitJob(page: Page, id: string, timeout: number): Promise<{ status: string }> {
  let job = { status: 'running' };
  await expect
    .poll(
      async () => {
        job = await call<{ status: string }>(page, 'job.get', { id });
        return job.status;
      },
      { timeout, intervals: [500] },
    )
    .not.toMatch(/^(running|queued)$/);
  return job;
}

/** Engine processes still training from this Project's folder (should be none once it is closed). */
function trainingProcesses(projectDir: string): number {
  const ps = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      "(Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like '*biotensor_engine*train*' -and $_.CommandLine -like ('*' + $env:BT_DIR + '*') }).Count",
    ],
    { encoding: 'utf8', env: { ...process.env, BT_DIR: projectDir } },
  );
  return Number(ps.stdout.trim() || '0');
}

test('close and reopen at once, 10 times for each task', async () => {
  test.setTimeout(300_000);
  const profile = profileCopy();
  const { app, page } = await start(profile);
  const times: Record<string, number[]> = {};
  for (const task of ['classification', 'detection', 'instance-segmentation']) {
    const name = `Reopen ${task}`;
    const folder = await create(page, name, task);
    times[task] = [];
    for (let i = 0; i < 10; i++) {
      await closeFromHome(page);
      expect(existsSync(path.join(folder, 'project.lock')), 'close releases the lock').toBe(false);
      times[task].push(await reopen(app, page, folder, name));
      const lock = JSON.parse(readFileSync(path.join(folder, 'project.lock'), 'utf8')) as { pid: number };
      expect(lock.pid).toBeGreaterThan(0);
    }
    intact(folder);
    expect(sql(folder, 'SELECT task FROM project')).toEqual([[task]]);
  }
  expect(crashes(profile)).toEqual([]);
  test.info().annotations.push({ type: 'reopen-ms', description: JSON.stringify(times) });
});

test('quit and start the app again at once, then open the Project (5 times)', async () => {
  test.setTimeout(300_000);
  const profile = profileCopy();
  let { app, page } = await start(profile);
  const folder = await create(page, 'Relaunch', 'detection');
  for (let i = 0; i < 5; i++) {
    await stop(app);
    ({ app, page } = await start(profile));
    await reopen(app, page, folder, 'Relaunch');
  }
  intact(folder);
  expect(crashes(profile)).toEqual([]);
});

test('reopen right after an annotation save keeps the shapes', async () => {
  test.setTimeout(180_000);
  const profile = profileCopy();
  const { app, page } = await start(profile);
  const folder = await create(page, 'Saved shapes', 'detection');
  pictures(path.join(work, 'shapes'), 4);
  await go(page, 'dataset');
  await answerFolder(app, path.join(work, 'shapes'));
  await page.getByTestId('dataset-import-folder').click();
  await expect(page.getByTestId('dataset-import-status')).toContainText('เสร็จ', { timeout: 60_000 });
  const cls = await call<{ id: number }>(page, 'class.create', { name: 'part' });
  const ids = (sql(folder, 'SELECT id FROM image ORDER BY id') as [number][]).map((r) => r[0]);
  for (const [n, id] of ids.entries()) {
    await call(page, 'annotation.saveShapes', {
      image_id: id,
      shapes: [{ class_id: cls.id, kind: 'box', box: [4 + n, 6, 30, 20] }],
    });
    // close straight after the save returns, then open again
    await closeFromHome(page);
    await reopen(app, page, folder, 'Saved shapes');
    const back = await call<{ shapes: { box?: number[] }[] }>(page, 'annotation.shapes', { image_id: id });
    expect(back.shapes.map((s) => s.box)).toEqual([[4 + n, 6, 30, 20]]);
  }
  intact(folder);
  expect(crashes(profile)).toEqual([]);
});

test('reopen after training, after export and while training is stopping', async () => {
  test.skip(!existsSync(ENGINE_PY), 'AI engine venv not installed');
  test.setTimeout(900_000);
  const profile = profileCopy();
  const { app, page } = await start(profile);
  const name = 'Trained';
  const folder = await create(page, name, 'classification');
  const kinds = pictures(path.join(work, 'train'), 12);
  await go(page, 'dataset');
  await answerFolder(app, path.join(work, 'train'));
  await page.getByTestId('dataset-import-folder').click();
  await expect(page.getByTestId('dataset-import-status')).toContainText('เสร็จ', { timeout: 60_000 });
  const a = await call<{ id: number }>(page, 'class.create', { name: 'red' });
  const b = await call<{ id: number }>(page, 'class.create', { name: 'blue' });
  const rows = sql(folder, 'SELECT id, sha256 FROM image ORDER BY id') as [number, string][];
  const red = rows.filter((r) => kinds[r[1]] === 'red').map((r) => r[0]);
  const blue = rows.filter((r) => kinds[r[1]] === 'blue').map((r) => r[0]);
  expect([red.length, blue.length]).toEqual([6, 6]);
  await call(page, 'annotation.setLabel', { image_ids: red, class_id: a.id });
  await call(page, 'annotation.setLabel', { image_ids: blue, class_id: b.id });
  const config = {
    architecture: 'mobilenet_v3_large',
    batch_size: 4,
    image_size: 64,
    learning_rate: 5e-4,
    device: 'auto',
    pretrained: false,
  };

  // after training
  const run1 = await call<{ job_id: string; run_id: number }>(page, 'train.start', { ...config, epochs: 2 });
  expect((await waitJob(page, run1.job_id, 600_000)).status).toBe('completed');
  await closeFromHome(page);
  await reopen(app, page, folder, name);
  const runs = await call<{ runs: { id: number; status: string; model?: { id: number } | null }[] }>(
    page,
    'train.runs',
    {},
  );
  const done = runs.runs.find((r) => r.id === run1.run_id);
  expect(done?.status).toBe('completed');
  expect(done?.model?.id).toBeGreaterThan(0);

  // after export
  const exp = await call<{ job_id: string; name: string }>(page, 'export.run', { model_id: done!.model!.id });
  expect((await waitJob(page, exp.job_id, 300_000)).status).toBe('completed');
  await closeFromHome(page);
  await reopen(app, page, folder, name);
  const exports = await call<{ exports: { name: string }[] }>(page, 'export.list', {});
  expect(exports.exports.map((e) => e.name)).toContain(exp.name);
  expect(existsSync(path.join(folder, 'exports', exp.name))).toBe(true);

  // while training is still running (no early stop): closing stops it, the Project opens again at once
  const run2 = await call<{ job_id: string; run_id: number }>(page, 'train.start', {
    ...config,
    epochs: 300,
    patience: 300,
  });
  await expect
    .poll(
      async () =>
        (await call<{ detail: { epoch?: number } }>(page, 'job.get', { id: run2.job_id })).detail.epoch ?? 0,
      { timeout: 300_000, intervals: [500] },
    )
    .toBeGreaterThan(1);
  const before = await call<{ status: string }>(page, 'job.get', { id: run2.job_id });
  expect(before.status, 'training is still running when the Project closes').toBe('running');
  const closed = await page.evaluate(async () => window.forge!.project.close());
  expect(closed.ok).toBe(true);
  expect(trainingProcesses(folder), 'the engine stopped training when the Project closed').toBe(0);
  await reopen(app, page, folder, name);
  const status = (): string =>
    ((sql(folder, `SELECT status FROM training_run WHERE id = ${String(run2.run_id)}`) as [string][])[0] ?? [
      '',
    ])[0];
  const after = status();
  // STOP after the first epoch ends training and keeps the best model so far (engine design): the run is
  // completed, marked stopped by the user, well before its 300 epochs
  expect(after).toBe('completed');
  const job2 = await call<{ result: { stopped_by_user?: boolean } | null }>(page, 'job.get', {
    id: run2.job_id,
  });
  expect(job2.result?.stopped_by_user).toBe(true);
  const epochs = (
    sql(folder, `SELECT MAX(epoch) FROM metric WHERE run_id = ${String(run2.run_id)}`) as [number][]
  )[0]![0];
  expect(epochs).toBeGreaterThan(1);
  expect(epochs).toBeLessThan(300);
  expect(sql(folder, `SELECT COUNT(*) FROM model_version WHERE run_id = ${String(run2.run_id)}`)).toEqual([
    [1],
  ]);
  await page.waitForTimeout(5_000);
  expect(status(), 'nothing changes the run after the Project was opened again').toBe(after);
  expect(existsSync(path.join(folder, 'runs', String(run2.run_id), 'STOP'))).toBe(false);
  intact(folder);
  expect(crashes(profile)).toEqual([]);
  await page.screenshot({ path: path.join(SHOTS, 'b06-reopen-after-training.png'), fullPage: true });
});

test('another program has license.dat open for a moment while a Project opens', async () => {
  test.setTimeout(180_000);
  const profile = profileCopy();
  const { app, page } = await start(profile);
  const folder = await create(page, 'Licence busy', 'detection');
  await closeFromHome(page);
  const licence = path.join(profile, 'license', 'license.dat');
  expect(existsSync(licence)).toBe(true);
  const { released } = await holdOpen(licence, 1);
  await reopen(app, page, folder, 'Licence busy');
  await released;
  expect(crashes(profile)).toEqual([]);
});

test('license.dat kept open by another program: a clear message, then it opens once the file is free', async () => {
  test.setTimeout(180_000);
  const profile = profileCopy();
  const { app, page } = await start(profile);
  const folder = await create(page, 'Licence held', 'detection');
  await closeFromHome(page);
  const { released } = await holdOpen(path.join(profile, 'license', 'license.dat'), 8);
  await go(page, 'home');
  await answerFolder(app, folder);
  await page.getByTestId('home-open-project').click();
  const error = page.getByTestId('home-project-error');
  await expect(error).toBeVisible({ timeout: 30_000 });
  await expect(error).toContainText('โปรแกรมอื่น');
  await expect(error).not.toContainText('BT-ENG-9000');
  await page.screenshot({ path: path.join(SHOTS, 'b06-licence-busy.png'), fullPage: true });
  await released;
  await reopen(app, page, folder, 'Licence held');
  expect(crashes(profile)).toEqual([]);
});

test('another program has project.lock open while the Project closes', async () => {
  test.setTimeout(180_000);
  const profile = profileCopy();
  const { app, page } = await start(profile);
  const folder = await create(page, 'Lock busy', 'instance-segmentation');
  const { released } = await holdOpen(path.join(folder, 'project.lock'), 1.5);
  await closeFromHome(page);
  await reopen(app, page, folder, 'Lock busy');
  await released;
  // the reopened Project holds a lock of its own
  const lock = JSON.parse(readFileSync(path.join(folder, 'project.lock'), 'utf8')) as { pid: number };
  expect(lock.pid).toBeGreaterThan(0);
  await closeFromHome(page);
  await expect.poll(() => existsSync(path.join(folder, 'project.lock')), { timeout: 10_000 }).toBe(false);
  expect(crashes(profile)).toEqual([]);
});
