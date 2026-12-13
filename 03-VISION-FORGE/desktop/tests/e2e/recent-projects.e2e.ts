/**
 * BT-04.01.06 Recent Projects, end to end: real Electron, real engine host, real local License Server and real
 * Project folders in a temporary location. The list must survive an app restart and never touch a Project folder
 * when an entry is removed.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

let server: LicenseServer;
let profile: string;
let work: string;
const opened: ElectronApplication[] = [];

test.describe.configure({ mode: 'serial' });

/** Makes a Project with the engine host's own code (synthetic, outside the app under test). */
function makeProject(parent: string, name: string): string {
  const script = [
    'import sys',
    'from bt_license_client import LicenseStatus, State',
    'from bt_forge_host.project_service import ProjectService',
    'st = LicenseStatus(state=State.ACTIVE, entitlements={"forge.task.detection": True})',
    'out = ProjectService("0.0.9", lambda: st).create({"name": sys.argv[2], "task": "detection", "location": sys.argv[1]})',
    'print(out["path"])',
  ].join('\n');
  const out = spawnSync(PYTHON, ['-c', script, parent, name], { encoding: 'utf8' });
  expect(out.status, out.stderr).toBe(0);
  return out.stdout.trim();
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18094);
  profile = newProfile();
  work = newProfile();
  const first = await launch(profile, server.configPath);
  await activate(await mainWindow(first), 'sample1@example.com', server.password);
  await first.close();
});

test.afterAll(async () => {
  await server.stop();
  for (const dir of [profile, work]) rmSync(dir, { recursive: true, force: true });
});

test.afterEach(async () => {
  for (const app of opened.splice(0)) await app.close().catch(() => {});
});

async function start(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await launch(profile, server.configPath);
  opened.push(app);
  return { app, page: await mainWindow(app) };
}

async function pickInDialog(app: ElectronApplication, folder: string): Promise<void> {
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
  }, folder);
}

async function openViaDialog(
  app: ElectronApplication,
  page: Page,
  folder: string,
  name: string,
): Promise<void> {
  await pickInDialog(app, folder);
  await page.getByTestId('home-open-project').click();
  await expect(page.getByTestId('home-project-name')).toHaveText(name);
}

test('opened projects are listed newest first and stay listed after a restart', async () => {
  const shrimp = makeProject(work, 'Shrimp ตัวอย่าง');
  const line = makeProject(work, 'Line ตัวอย่าง');

  const one = await start();
  await expect(one.page.getByTestId('home-recent-empty')).toBeVisible();
  await openViaDialog(one.app, one.page, shrimp, 'Shrimp ตัวอย่าง');
  await one.page.getByTestId('home-close-project').click();
  await openViaDialog(one.app, one.page, line, 'Line ตัวอย่าง');
  const items = one.page.getByTestId('home-recent-list').getByRole('listitem');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('Line ตัวอย่าง');
  await expect(items.nth(0)).toContainText('เปิดอยู่');
  await expect(items.nth(1)).toContainText('Shrimp ตัวอย่าง');
  await one.app.close();

  // The list is kept on this computer only, in the app's own data folder
  const stored = JSON.parse(readFileSync(path.join(profile, 'recent-projects.json'), 'utf8')) as {
    projects: { path: string }[];
  };
  expect(stored.projects.map((p) => p.path)).toEqual([line, shrimp]);

  // Restart: open the older project in one click, no dialog
  const two = await start();
  const list = two.page.getByTestId('home-recent-list');
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await two.app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => {
      throw new Error('the dialog must not be used to open a recent project');
    };
  });
  await two.page.getByRole('button', { name: 'เปิด Shrimp ตัวอย่าง' }).click();
  await expect(two.page.getByTestId('home-project-name')).toHaveText('Shrimp ตัวอย่าง');
  await expect(list.getByRole('listitem').nth(0)).toContainText('Shrimp ตัวอย่าง');
  await two.page.screenshot({ path: path.join(SHOTS, 'bt-04.01.06-recent.png'), fullPage: true });
});

test('a moved project is marked; removing it from the list leaves the folder alone', async () => {
  const gone = makeProject(work, 'Moved ตัวอย่าง');
  const one = await start();
  await openViaDialog(one.app, one.page, gone, 'Moved ตัวอย่าง');
  await one.page.getByTestId('home-close-project').click();
  await one.app.close();

  const elsewhere = `${gone}-elsewhere`;
  renameSync(gone, elsewhere);

  const two = await start();
  const item = two.page
    .getByTestId('home-recent-list')
    .getByRole('listitem')
    .filter({ hasText: 'Moved ตัวอย่าง' });
  await expect(item).toContainText('ไม่พบโฟลเดอร์');
  await expect(item.getByRole('button', { name: /^เปิด / })).toHaveCount(0);
  await two.page.screenshot({ path: path.join(SHOTS, 'bt-04.01.06-missing.png'), fullPage: true });
  await item.getByRole('button', { name: 'ลบ Moved ตัวอย่าง ออกจากรายการ' }).click();
  await expect(two.page.getByTestId('home-recent-list').getByText('Moved ตัวอย่าง')).toHaveCount(0);
  expect(existsSync(path.join(elsewhere, 'project.db'))).toBe(true);
});
