/**
 * BT-04.01.05 Open Project, end to end: real Electron, real engine host, real local License Server and real
 * Project folders in temporary locations. Two app instances run side by side to test the edit lock.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

let server: LicenseServer;
let professional: string;
let work: string; // folder holding the sample Projects
const opened: ElectronApplication[] = [];
const folders: string[] = [];

test.describe.configure({ mode: 'serial' });

/** Makes a Project with the engine host's own code (synthetic, outside the app under test). */
function makeProject(parent: string, name: string, schemaVersion?: number): string {
  const script = [
    'import sqlite3, sys',
    'from pathlib import Path',
    'from bt_license_client import LicenseStatus, State',
    'from bt_forge_host.project_service import ProjectService',
    'st = LicenseStatus(state=State.ACTIVE, entitlements={"forge.task.detection": True})',
    'out = ProjectService("0.0.9", lambda: st).create({"name": sys.argv[2], "task": "detection", "location": sys.argv[1]})',
    'if len(sys.argv) > 3:',
    '    c = sqlite3.connect(Path(out["path"]) / "project.db")',
    '    c.execute("UPDATE meta SET value = ? WHERE key = \'schema_version\'", (sys.argv[3],)); c.commit(); c.close()',
    'print(out["path"])',
  ].join('\n');
  const args = ['-c', script, parent, name, ...(schemaVersion ? [String(schemaVersion)] : [])];
  const out = spawnSync(PYTHON, args, { encoding: 'utf8' });
  expect(out.status, out.stderr).toBe(0);
  return out.stdout.trim();
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18093);
  professional = newProfile();
  work = newProfile();
  const first = await launch(professional, server.configPath);
  await activate(await mainWindow(first), 'sample1@example.com', server.password);
  await first.close();
});

test.afterAll(async () => {
  await server.stop();
  for (const dir of [professional, work, ...folders]) rmSync(dir, { recursive: true, force: true });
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

/** The system folder dialog cannot be clicked by Playwright: answer it with this folder (test only). */
async function pickInDialog(app: ElectronApplication, folder: string | null): Promise<void> {
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: f === null, filePaths: f === null ? [] : [f] });
  }, folder);
}

test('open a project from the dialog, keep it after a UI reload, close releases the lock', async () => {
  const folder = makeProject(work, 'Shrimp HP ตัวอย่าง');
  const { app, page } = await open(newProfile(professional));

  await pickInDialog(app, null); // cancelled: nothing happens
  await page.getByTestId('home-open-project').click();
  await expect(page.getByTestId('home-project-open')).toHaveCount(0);

  await pickInDialog(app, folder);
  await page.getByTestId('home-open-project').click();
  await expect(page.getByTestId('home-project-name')).toHaveText('Shrimp HP ตัวอย่าง');
  await expect(page.getByTestId('project-name')).toContainText('Shrimp HP ตัวอย่าง');
  await expect(page.getByTestId('home-project-read-only')).toHaveCount(0);
  const lock = JSON.parse(readFileSync(path.join(folder, 'project.lock'), 'utf8')) as { pid: number };
  expect(lock.pid).toBeGreaterThan(0);
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.05-open.png'), fullPage: true });

  // The page reloads (e.g. after a renderer crash): the engine still has the Project open
  await page.reload();
  await expect(page.getByTestId('project-name')).toContainText('Shrimp HP ตัวอย่าง', { timeout: 30_000 });

  await page.getByTestId('home-close-project').click();
  await expect(page.getByTestId('project-name')).toHaveText('ยังไม่ได้เปิด Project');
  expect(existsSync(path.join(folder, 'project.lock'))).toBe(false);
});

test('quitting the app releases the lock', async () => {
  const folder = makeProject(work, 'Quit');
  const { app, page } = await open(newProfile(professional));
  await pickInDialog(app, folder);
  await page.getByTestId('home-open-project').click();
  await expect(page.getByTestId('home-project-name')).toHaveText('Quit');
  expect(existsSync(path.join(folder, 'project.lock'))).toBe(true);
  await app.close();
  await expect.poll(() => existsSync(path.join(folder, 'project.lock')), { timeout: 15_000 }).toBe(false);
});

test('a second app instance cannot edit a project that is already open', async () => {
  const folder = makeProject(work, 'Shared');
  const one = await open(newProfile(professional));
  await pickInDialog(one.app, folder);
  await one.page.getByTestId('home-open-project').click();
  await expect(one.page.getByTestId('home-project-name')).toHaveText('Shared');

  const two = await open(newProfile(professional)); // another profile = another running copy
  await pickInDialog(two.app, folder);
  await two.page.getByTestId('home-open-project').click();
  await expect(two.page.getByTestId('home-project-error')).toContainText('อีกหน้าต่างหนึ่ง');
  await expect(two.page.getByTestId('home-project-open')).toHaveCount(0);
  await two.page.screenshot({ path: path.join(SHOTS, 'bt-04.01.05-in-use.png') });

  // After the first copy closes the Project, the second one can open it
  await one.page.getByTestId('home-close-project').click();
  await two.page.getByTestId('home-open-project').click();
  await expect(two.page.getByTestId('home-project-name')).toHaveText('Shared');
});

test('a folder that is not a project, and a project from a newer app', async () => {
  const notProject = path.join(work, 'Just photos');
  mkdirSync(notProject);
  const newer = makeProject(work, 'From the future', 9);
  const { app, page } = await open(newProfile(professional));

  await pickInDialog(app, notProject);
  await page.getByTestId('home-open-project').click();
  await expect(page.getByTestId('home-project-error')).toContainText('ไม่ใช่ Project ของ Vision Forge');

  await pickInDialog(app, newer);
  await page.getByTestId('home-open-project').click();
  await expect(page.getByTestId('home-project-read-only')).toContainText('รุ่นที่ใหม่กว่า');
  await expect(page.getByTestId('project-name')).toContainText('อ่านอย่างเดียว');
  expect(existsSync(path.join(newer, 'project.lock'))).toBe(false); // read-only opens take no lock
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.05-read-only.png'), fullPage: true });
});

test('the renderer cannot open a folder the user did not pick', async () => {
  const folder = makeProject(work, 'Not picked');
  const { page } = await open(newProfile(professional));
  const res = await page.evaluate(async (f) => window.forge!.project.open(f), folder);
  expect(res).toMatchObject({ ok: false, error: { code: 'BT-ENG-0400' } });
  expect(existsSync(path.join(folder, 'project.lock'))).toBe(false);
});
