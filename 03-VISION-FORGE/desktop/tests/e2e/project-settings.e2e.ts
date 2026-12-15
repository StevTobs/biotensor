/**
 * BT-04.01.07 Project Settings, end to end: real Electron, real engine host, real local License Server and a real
 * Project folder in a temporary location. Checks the database itself, not only the screen.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { SHOTS, activate, launch, mainWindow, newProfile } from './support/app';
import { PYTHON, startLicenseServer, type LicenseServer } from './support/license-server';

let server: LicenseServer;
let profile: string;
let work: string;
const opened: ElectronApplication[] = [];

test.describe.configure({ mode: 'serial' });

function py(script: string, ...args: string[]): string {
  const out = spawnSync(PYTHON, ['-c', script, ...args], { encoding: 'utf8' });
  expect(out.status, out.stderr).toBe(0);
  return out.stdout.trim();
}

/** Makes a Project with the engine host's own code (synthetic, outside the app under test). */
function makeProject(name: string, annotated = false): string {
  return py(
    [
      'import sqlite3, sys',
      'from pathlib import Path',
      'from bt_license_client import LicenseStatus, State',
      'from bt_forge_host.project_service import ProjectService',
      'st = LicenseStatus(state=State.ACTIVE, entitlements={"forge.task.detection": True})',
      'out = ProjectService("0.0.9", lambda: st).create({"name": sys.argv[2], "task": "detection", "location": sys.argv[1]})',
      'if sys.argv[3] == "1":',
      '    c = sqlite3.connect(Path(out["path"]) / "project.db")',
      "    c.execute(\"INSERT INTO class (name, color) VALUES ('shrimp', '#FF0000')\")",
      "    c.execute(\"INSERT INTO source (kind, origin, imported_at) VALUES ('images', 'sample', '2026-12-14')\")",
      '    c.execute("INSERT INTO image (source_id, path, sha256, width, height, created_at) VALUES (1, \'images/a.jpg\', ?, 10, 10, \'2026-12-14\')", ("0" * 64,))',
      "    c.execute(\"INSERT INTO annotation (image_id, class_id, kind, geometry, updated_at) VALUES (1, 1, 'box', '[0,0,1,1]', '2026-12-14')\")",
      '    c.commit(); c.close()',
      'print(out["path"])',
    ].join('\n'),
    work,
    name,
    annotated ? '1' : '0',
  );
}

function dbRow(folder: string): { name: string; task: string } {
  const out = py(
    [
      'import json, sqlite3, sys',
      'c = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)',
      'n, t = c.execute("SELECT name, task FROM project").fetchone()',
      'print(json.dumps({"name": n, "task": t}))',
    ].join('\n'),
    path.join(folder, 'project.db'),
  );
  return JSON.parse(out) as { name: string; task: string };
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startLicenseServer(18095);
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

async function startWith(folder: string, name: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await launch(profile, server.configPath);
  opened.push(app);
  const page = await mainWindow(app);
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
  }, folder);
  await page.getByTestId('home-open-project').click();
  await expect(page.getByTestId('home-project-name')).toHaveText(name);
  await page.getByRole('link', { name: 'ตั้งค่า Project', exact: true }).click();
  await expect(page.getByTestId('project-settings-details')).toBeVisible();
  return { app, page };
}

test('rename and change task: saved in the project, folder keeps its name, kept after a restart', async () => {
  const folder = makeProject('Settings ตัวอย่าง');
  const { app, page } = await startWith(folder, 'Settings ตัวอย่าง');
  await expect(page.getByTestId('project-settings-details').locator('[data-key="path"] dd')).toHaveText(
    folder,
  );

  await page.getByTestId('project-settings-name').fill('Line Check ตัวอย่าง');
  await page.getByTestId('project-settings-task-classification').getByRole('radio').check();
  await page.getByTestId('project-settings-save').click();
  await expect(page.getByTestId('project-settings-saved')).toBeVisible();
  await expect(page.getByTestId('project-name')).toContainText('Line Check ตัวอย่าง');
  await expect(page.getByTestId('project-settings-details').locator('[data-key="task"] dd')).toHaveText(
    'Classification',
  );
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.07-settings.png'), fullPage: true });

  expect(dbRow(folder)).toEqual({ name: 'Line Check ตัวอย่าง', task: 'classification' });
  expect(existsSync(folder)).toBe(true); // same folder, same name
  await app.close();

  // After a restart the recent list and the project show the new name
  const again = await launch(profile, server.configPath);
  opened.push(again);
  const page2 = await mainWindow(again);
  await expect(page2.getByTestId('home-recent-list').getByRole('listitem').first()).toContainText(
    'Line Check ตัวอย่าง',
  );
});

test('a project with annotations keeps its task; an invalid name is refused before saving', async () => {
  const folder = makeProject('Annotated ตัวอย่าง', true);
  const { page } = await startWith(folder, 'Annotated ตัวอย่าง');
  await expect(page.getByTestId('project-settings-task-locked')).toBeVisible();
  await expect(page.getByTestId('project-settings-task-classification').getByRole('radio')).toBeDisabled();
  await expect(
    page.getByTestId('project-settings-details').locator('[data-key="annotations"] dd'),
  ).toHaveText('1');
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.07-locked.png'), fullPage: true });

  await page.getByTestId('project-settings-name').fill('bad/name');
  await expect(page.getByTestId('project-settings-save')).toBeDisabled();
  await page.getByTestId('project-settings-name').fill('CON');
  await expect(page.getByTestId('project-settings-save')).toBeDisabled();
  expect(dbRow(folder)).toEqual({ name: 'Annotated ตัวอย่าง', task: 'detection' });
});

test('the renderer cannot send other fields or change a closed project', async () => {
  const folder = makeProject('Guard ตัวอย่าง');
  const { page } = await startWith(folder, 'Guard ตัวอย่าง');
  const results = await page.evaluate(async () => {
    const p = window.forge!.project;
    const extra = await p.update({ name: 'X', path: 'C:\\elsewhere' } as never);
    const badTask = await p.update({ task: 'pose' } as never);
    await p.close();
    const closed = await p.update({ name: 'After close' });
    return { extra, badTask, closed };
  });
  expect(results.extra).toMatchObject({ ok: false, error: { code: 'BT-ENG-0400' } });
  expect(results.badTask).toMatchObject({ ok: false, error: { code: 'BT-ENG-0400' } });
  expect(results.closed).toMatchObject({ ok: false, error: { code: 'BT-ENG-2013' } });
  expect(dbRow(folder).name).toBe('Guard ตัวอย่าง');
});

test('BT-04.01.08 back up the open project into a checked zip in the picked folder', async () => {
  const folder = makeProject('Backup ตัวอย่าง', true);
  const { app, page } = await startWith(folder, 'Backup ตัวอย่าง');
  await expect(page.getByTestId('project-settings-details').locator('[data-key="backup"] dd')).toHaveText(
    'ยังไม่เคย',
  );
  const dest = path.join(work, 'backups');
  mkdirSync(dest, { recursive: true });
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
  }, dest);
  await page.getByTestId('project-backup-start').click();
  await expect(page.getByTestId('project-backup-done')).toBeVisible({ timeout: 60_000 });
  const zips = readdirSync(dest).filter((n) => n.endsWith('.zip'));
  expect(zips).toHaveLength(1);
  expect(zips[0]).toMatch(/^Backup-ตัวอย่าง-backup-\d{8}-\d{6}\.zip$/);
  expect(readdirSync(dest).filter((n) => n.endsWith('.part'))).toEqual([]);
  // The zip holds a readable copy of the database with the same project
  const listed = py(
    [
      'import json, sqlite3, sys, tempfile, zipfile, os',
      'z = zipfile.ZipFile(sys.argv[1])',
      'm = json.loads(z.read("backup.json"))',
      'd = tempfile.mkdtemp(); p = os.path.join(d, "p.db"); open(p, "wb").write(z.read("project.db"))',
      'c = sqlite3.connect(p); n = c.execute("SELECT name FROM project").fetchone()[0]; c.close()',
      'print(json.dumps({"name": n, "files": len(m["files"]), "format": m["format"]}))',
    ].join('\n'),
    path.join(dest, zips[0]!),
  );
  expect(JSON.parse(listed)).toEqual({ name: 'Backup ตัวอย่าง', files: 1, format: 'biotensor-forge-backup' });
  await expect(page.getByTestId('project-settings-details').locator('[data-key="backup"] dd')).not.toHaveText(
    'ยังไม่เคย',
  );
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.08-backup.png'), fullPage: true });

  // BT-04.01.09: import the file as a new Project in another folder; it opens with the same data
  const restoreTo = path.join(work, 'restored');
  mkdirSync(restoreTo, { recursive: true });
  await app.evaluate(
    ({ dialog }, picks) => {
      let n = 0;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picks[n++] ?? ''] });
    },
    [path.join(dest, zips[0]!), restoreTo],
  );
  await page.getByRole('link', { name: 'หน้าหลัก', exact: true }).click();
  await page.getByTestId('home-import-project').click();
  await expect(page.getByTestId('home-project-path')).toHaveText(path.join(restoreTo, 'Backup ตัวอย่าง'), {
    timeout: 60_000,
  });
  await expect(page.getByTestId('project-name')).toContainText('Backup ตัวอย่าง');
  expect(dbRow(path.join(restoreTo, 'Backup ตัวอย่าง'))).toEqual({ name: 'Backup ตัวอย่าง', task: 'detection' });
  await page.screenshot({ path: path.join(SHOTS, 'bt-04.01.09-import.png'), fullPage: true });
});

test('BT-04.01.09 a file that is not a project is explained and nothing is created', async () => {
  const folder = makeProject('Import Check ตัวอย่าง');
  const { app, page } = await startWith(folder, 'Import Check ตัวอย่าง');
  const fake = path.join(work, 'not-a-project.zip');
  writeFileSync(fake, 'not a zip');
  const into = path.join(work, 'into');
  mkdirSync(into, { recursive: true });
  await app.evaluate(
    ({ dialog }, picks) => {
      let n = 0;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picks[n++] ?? ''] });
    },
    [fake, into],
  );
  await page.getByRole('link', { name: 'หน้าหลัก', exact: true }).click();
  await page.getByTestId('home-import-project').click();
  await expect(page.getByTestId('home-import-error')).toContainText('ไม่ใช่ไฟล์ Project');
  expect(readdirSync(into)).toEqual([]);
});
