/**
 * BT-04.01.04 Create Project, end to end: real Electron, real engine host, real local License Server, real
 * files. Projects are written to temporary folders only (BT_FORGE_PROJECTS_DIR), never to Documents.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

let server: LicenseServer;
let professional: string; // profile activated with the sample Professional licence
const opened: ElectronApplication[] = [];
const folders: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18092);
  professional = newProfile();
  const first = await launch(professional, server.configPath);
  await activate(await mainWindow(first), 'sample1@example.com', server.password);
  await first.close();
});

test.afterAll(async () => {
  await server.stop();
  for (const dir of [professional, ...folders]) rmSync(dir, { recursive: true, force: true });
});

test.afterEach(async () => {
  for (const app of opened.splice(0)) await app.close().catch(() => {});
});

async function open(userData: string): Promise<{ app: ElectronApplication; page: Page }> {
  folders.push(userData);
  const app = await launch(userData, server.configPath);
  opened.push(app);
  return { app, page: await mainWindow(app) };
}

/** Reads a created project.db with Python's sqlite3 (the test does not trust the app's own report). */
function readProject(dbPath: string): {
  meta: Record<string, string>;
  project: string[][];
  integrity: string;
} {
  const script = [
    'import json, sqlite3, sys',
    'c = sqlite3.connect(sys.argv[1])',
    'print(json.dumps({"meta": dict(c.execute("SELECT key, value FROM meta")),',
    '  "project": [list(r) for r in c.execute("SELECT name, task FROM project")],',
    '  "integrity": c.execute("PRAGMA integrity_check").fetchone()[0]}))',
  ].join('\n');
  const out = spawnSync(PYTHON, ['-I', '-c', script, dbPath], { encoding: 'utf8' });
  expect(out.status, out.stderr).toBe(0);
  return JSON.parse(out.stdout) as ReturnType<typeof readProject>;
}

async function createInDialog(page: Page, name: string, task: string): Promise<void> {
  await page.getByTestId('home-create-project').click();
  const dialog = page.getByTestId('create-project-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByTestId('project-name-input').fill(name);
  await page.getByTestId(`project-task-${task}`).click();
  await page.getByTestId('project-create-submit').click();
}

test('create a project in the default folder: folder, database and success message', async () => {
  const userData = newProfile(professional);
  const { page } = await open(userData);
  const projects = path.join(userData, 'projects');
  const name = 'Shrimp HP ตัวอย่าง';

  await createInDialog(page, name, 'detection');
  // A new Project opens straight away (BT-04.01.05)
  await expect(page.getByTestId('home-project-open')).toContainText(name);
  await expect(page.getByTestId('home-project-open')).toContainText('Object Detection');
  await expect(page.getByTestId('home-project-path')).toHaveText(path.join(projects, name));
  await expect(page.getByTestId('project-name')).toContainText(name);
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.04-created.png'), fullPage: true });

  const root = path.join(projects, name);
  // project.lock: open for editing; -wal / -shm: SQLite files while the database is open
  const files = readdirSync(root).filter((n) => !n.startsWith('project.db-'));
  expect(files.sort()).toEqual(['exports', 'images', 'masks', 'project.db', 'project.lock', 'runs']);
  expect(readdirSync(projects).filter((n) => n.endsWith('.creating'))).toEqual([]);
  const db = readProject(path.join(root, 'project.db'));
  expect(db.integrity).toBe('ok');
  expect(db.project).toEqual([[name, 'detection']]);
  expect(db.meta['format']).toBe('biotensor-forge-project');
  expect(db.meta['schema_version']).toBe('1');
  expect(db.meta['created_with_app_version']).toMatch(/^\d+\.\d+\.\d+/);

  // The same name again: explained, nothing overwritten
  writeFileSync(path.join(root, 'images', 'keep.txt'), 'sample customer file');
  await createInDialog(page, name, 'classification');
  await expect(page.getByTestId('project-error')).toContainText('มีโฟลเดอร์หรือไฟล์ชื่อนี้อยู่แล้ว');
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.04-duplicate.png') });
  expect(readFileSync(path.join(root, 'images', 'keep.txt'), 'utf8')).toBe('sample customer file');
  expect(readProject(path.join(root, 'project.db')).project).toEqual([[name, 'detection']]);
});

test('a folder picked in the system dialog is used', async () => {
  const userData = newProfile(professional);
  const { app, page } = await open(userData);
  const picked = path.join(userData, 'picked folder');
  mkdirSync(picked);
  await app.evaluate(({ dialog }, folder) => {
    // Stub only for this test run: the real dialog cannot be clicked by Playwright.
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, picked);

  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  await page.getByRole('button', { name: 'เลือกโฟลเดอร์…' }).click();
  await expect(page.getByTestId('project-location')).toHaveText(picked);
  await page.getByTestId('project-name-input').fill('Picked');
  await page.getByTestId('project-task-instance-segmentation').click();
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.04-dialog.png') });
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('home-project-path')).toHaveText(path.join(picked, 'Picked'));
  expect(readProject(path.join(picked, 'Picked', 'project.db')).project).toEqual([
    ['Picked', 'instance-segmentation'],
  ]);
});

test('the renderer cannot create a project outside a folder the user chose', async () => {
  const userData = newProfile(professional);
  const { page } = await open(userData);
  const outside = path.join(userData, 'not-chosen');
  mkdirSync(outside);
  const results = await page.evaluate(async (folder) => {
    const forge = window.forge!;
    const before = await forge.project.create({ name: 'X', task: 'detection', location: folder });
    const parent = await forge.project.create({ name: 'X', task: 'detection', location: `${folder}\\..` });
    const odd = await forge.project.create({ name: 'X', task: 'segmentation' as never, location: folder });
    return { before, parent, odd };
  }, outside);
  for (const r of Object.values(results))
    expect(r).toMatchObject({ ok: false, error: { code: 'BT-ENG-0400' } });
  expect(readdirSync(outside)).toEqual([]);
  expect(existsSync(path.join(userData, 'X'))).toBe(false);
});

test('Lite trial: Instance Segmentation is not included, the engine refuses it too', async () => {
  const userData = newProfile();
  const { page } = await open(userData);
  await activate(page, await server.newAccount(), server.password, 'trial');

  await page.getByTestId('home-create-project').click();
  await expect(page.getByTestId('project-location')).not.toHaveText('กำลังเตรียม…');
  const seg = page.getByTestId('project-task-instance-segmentation');
  await expect(seg).toHaveAttribute('data-included', 'false');
  await expect(seg.locator('input')).toBeDisabled();
  await expect(seg).toContainText('ไม่รวมในสิทธิ์ของคุณ');
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.04-lite.png') });

  // Even if the page asked directly, the engine checks the licence (forge.task.segmentation)
  const projects = path.join(userData, 'projects');
  const direct = await page.evaluate(
    async (folder) =>
      window.forge!.project.create({ name: 'Seg', task: 'instance-segmentation', location: folder }),
    projects,
  );
  expect(direct).toMatchObject({
    ok: false,
    error: { code: 'BT-ENG-2006', feature: 'forge.task.segmentation' },
  });
  expect(existsSync(path.join(projects, 'Seg'))).toBe(false);

  await page.getByTestId('project-name-input').fill('Lite det');
  await page.getByTestId('project-task-detection').click();
  await page.getByTestId('project-create-submit').click();
  await expect(page.getByTestId('home-project-open')).toContainText('Lite det');
  expect(readProject(path.join(projects, 'Lite det', 'project.db')).project).toEqual([
    ['Lite det', 'detection'],
  ]);
});
