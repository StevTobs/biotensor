// Positive / negative security tests for biotensor-qa-guard.mjs (qa-runs/bug02/QA-* allowlist, link creation,
// earlier evidence read-only, stop audit) and its older rules.
// Run from the Workspace:  node --test .claude/hooks/biotensor-qa-guard.test.mjs
// Spawns the real hook with sample tool calls. Its own fixtures: folders qa-runs/bug02/QA-guardtest-old (empty),
// QA-guardtest-j and QA-guardtest-stop (with junctions) and junction QA-evil-j, all removed at the end with
// `cmd /c rmdir` (junctions: removes the link only) and non-recursive rmdir; plus the hook's snapshot files for the
// test agent ids in BIOTENSOR-QA-evidence\.guard.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const HOOK = process.env.GUARD_HOOK_UNDER_TEST || path.join(path.dirname(fileURLToPath(import.meta.url)), 'biotensor-qa-guard.mjs');
const WS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DESKTOP = path.dirname(WS);
const BUG02 = path.join(WS, 'qa-runs', 'bug02');
const QA = path.join(BUG02, 'QA-guardtest'); // never created: the hook only checks paths
const OLD = path.join(BUG02, 'QA-guardtest-old'); // exists before the session starts = earlier evidence
const JDIR = path.join(BUG02, 'QA-guardtest-j');
const STOPDIR = path.join(BUG02, 'QA-guardtest-stop');
const EVIL = path.join(BUG02, 'QA-evil-j');
const AGENT = 'guard-selftest';
const AGENT_NOLIST = 'guard-selftest-nolist';
const AGENT_STOP = 'guard-selftest-stop';
const GUARD_DIR = path.join(DESKTOP, 'BIOTENSOR-QA-evidence', '.guard');
const LINK_REASON = /links is not allowed/;
let outside = '';

function run(tool, toolInput, agent = AGENT, mode = 'pre', root = WS) {
  const env = { ...process.env, CLAUDE_PROJECT_DIR: root };
  if (root === null) delete env.CLAUDE_PROJECT_DIR;
  const r = spawnSync(process.execPath, [HOOK, mode], {
    input: JSON.stringify({ tool_name: tool, tool_input: toolInput, agent_id: agent }),
    env,
    encoding: 'utf8',
  });
  return { code: r.status, err: r.stderr.trim() };
}
const write = (file, agent) => run('Write', { file_path: file, content: 'x' }, agent);
const bash = (command) => run('Bash', { command });
const ps = (command) => run('PowerShell', { command });
const allowed = (r) => assert.equal(r.code, 0, `expected allowed, got: ${r.err}`);
const denied = (r, reason) => {
  assert.equal(r.code, 2, 'expected denied, but the hook allowed it');
  if (reason) assert.match(r.err, reason);
};
const fwd = (p) => p.replace(/\\/g, '/');
const gitBash = (p) => fwd(p).replace(/^([A-Za-z]):/, (_m, d) => `/${d.toLowerCase()}`);
const junction = (link, target) => execFileSync('cmd', ['/c', 'mklink', '/J', link, target], { stdio: 'ignore' });
const unjunction = (link) => {
  if (existsSync(link)) execFileSync('cmd', ['/c', 'rmdir', link], { stdio: 'ignore' }); // removes the link only
};
const snap = (agent) => path.join(GUARD_DIR, `snapshot-${agent}.json`);

before(() => {
  for (const a of [AGENT, AGENT_NOLIST, AGENT_STOP]) {
    rmSync(snap(a), { force: true });
    rmSync(snap(a).replace(/\.json$/, '.diff.json'), { force: true });
  }
  mkdirSync(OLD); // earlier evidence: exists when the session starts
  allowed(bash('echo start')); // first guarded call: the session snapshot is taken now
  // made AFTER the snapshot, so they count as this session's folders: only the link checks can refuse them
  outside = mkdtempSync(path.join(os.tmpdir(), 'guard-outside-'));
  mkdirSync(JDIR);
  junction(path.join(JDIR, 'escape'), outside);
  junction(path.join(JDIR, 'nm'), path.join(WS, '03-VISION-FORGE', 'desktop', 'node_modules'));
  junction(EVIL, path.join(WS, '03-VISION-FORGE', 'desktop'));
  // the stop-audit session starts after those fixtures: for it they are earlier folders, not its own
  allowed(run('Bash', { command: 'echo start' }, AGENT_STOP));
});

after(() => {
  unjunction(path.join(JDIR, 'escape'));
  unjunction(path.join(JDIR, 'nm'));
  unjunction(path.join(STOPDIR, 'link'));
  unjunction(EVIL);
  for (const d of [JDIR, STOPDIR, OLD]) if (existsSync(d)) rmdirSync(d); // empty now; non-recursive on purpose
  if (outside) rmdirSync(outside);
  for (const a of [AGENT, AGENT_NOLIST, AGENT_STOP]) {
    rmSync(snap(a), { force: true });
    rmSync(snap(a).replace(/\.json$/, '.diff.json'), { force: true });
  }
});

describe('allowed: new QA-* run folders under qa-runs/bug02 made in this session', () => {
  it('Write, Windows path', () => allowed(write(path.join(QA, 'README.md'))));
  it('Write, forward slashes, other letter case, sub folder', () =>
    allowed(write(fwd(path.join(QA, 'Results', 'run.json')).toUpperCase().replace(/^C:/, 'c:'))));
  it('Write the run folder entry itself (mkdir via a file tool)', () => allowed(write(QA)));
  it('Bash mkdir + redirect into the QA folder', () =>
    allowed(bash(`mkdir -p "${fwd(QA)}/results" && echo hi > "${fwd(QA)}/results/a.txt"`)));
  it('Bash, Git Bash /c/ path', () => allowed(bash(`echo hi > ${gitBash(QA)}/b.txt`)));
  it('PowerShell Out-File and New-Item -ItemType Directory (a plain folder is fine)', () => {
    allowed(ps(`'x' | Out-File -FilePath "${QA}\\c.txt"`));
    allowed(ps(`New-Item -ItemType Directory -Force "${QA}\\sub"`));
  });
  it('old areas still allowed: QA evidence folder, test code in the QA worktree', () => {
    allowed(write(path.join(DESKTOP, 'BIOTENSOR-QA-evidence', 'note.txt')));
    allowed(write(path.join(DESKTOP, 'BIOTENSOR-QA', 'tests', 'x.test.ts')));
  });
});

describe('denied: link creation (fail closed, any target)', () => {
  it('cmd mklink /J, /D and hard link, also chained with a write through the link in one command', () => {
    denied(bash(`cmd //c mklink //J "${fwd(QA)}/l" "C:/Windows"`), LINK_REASON);
    denied(bash(`mkdir -p "${fwd(QA)}" && cmd //c mklink //J "${fwd(QA)}/l" "${fwd(WS)}/03-VISION-FORGE" && echo x > "${fwd(QA)}/l/x.ts"`), LINK_REASON);
    denied(ps(`cmd /c mklink /D "${QA}\\l" "${WS}"`), LINK_REASON);
    denied(ps(`cmd /c mklink /H "${QA}\\h.txt" "${WS}\\AGENTS.md"`), LINK_REASON);
  });
  it('PowerShell New-Item junction / symbolic link / hard link, also the ni alias and short -I', () => {
    denied(ps(`New-Item -ItemType Junction -Path "${QA}\\l" -Target "${WS}" ; Set-Content "${QA}\\l\\AGENTS.md" x`), LINK_REASON);
    denied(ps(`New-Item -Path "${QA}\\l" -ItemType "SymbolicLink" -Value C:\\Windows`), LINK_REASON);
    denied(ps(`ni "${QA}\\h" -I HardLink -Value "${WS}\\AGENTS.md"`), LINK_REASON);
    denied(ps(`[System.IO.Directory]::CreateSymbolicLink("${QA}\\l", "${WS}")`), LINK_REASON);
  });
  it('ln, fsutil, junction.exe', () => {
    denied(bash(`ln -s /c/Windows "${fwd(QA)}/l"`), LINK_REASON);
    denied(bash(`cd "${fwd(QA)}" && ln ../../../../AGENTS.md hard.md`), LINK_REASON);
    denied(ps(`fsutil hardlink create "${QA}\\h" "${WS}\\AGENTS.md"`), LINK_REASON);
    denied(ps(`fsutil reparsepoint query "${QA}"`), LINK_REASON);
    denied(ps(`junction64.exe "${QA}\\l" "${WS}"`), LINK_REASON);
  });
  it('link creation from scripts given on the command line (Python, Node)', () => {
    denied(bash(`PYTHONDONTWRITEBYTECODE=1 python -c "import os; os.symlink('C:/', r'${QA}\\l')"`), LINK_REASON);
    denied(bash(`PYTHONDONTWRITEBYTECODE=1 python -c "import _winapi; _winapi.CreateJunction('C:/x', 'y')"`), LINK_REASON);
    denied(bash(`PYTHONDONTWRITEBYTECODE=1 python -c "from pathlib import Path; Path('l').symlink_to('C:/')"`), LINK_REASON);
    denied(bash(`node -e "require('fs').symlinkSync('C:/', 'l', 'junction')"`), LINK_REASON);
    denied(bash(`node -e "require('fs').linkSync('a', 'b')"`), LINK_REASON);
  });
  it('archive extraction into the repository (archives can carry links)', () => {
    denied(bash(`tar -xf a.tar -C "${fwd(QA)}"`));
    denied(ps(`Expand-Archive a.zip -DestinationPath "${QA}"`));
  });
});

describe('denied: earlier evidence, traversal, junctions, everything else in the repository', () => {
  it('a QA-* folder that existed when the session started is read-only (earlier QA evidence)', () => {
    denied(write(path.join(OLD, 'README.md')));
    denied(bash(`echo x > "${fwd(OLD)}/a.txt"`));
    denied(write(path.join(BUG02, 'QA-STABILIZE-20261221', 'README.txt')));
  });
  it('fail closed: without the session start list no QA-* folder is writable', () => {
    mkdirSync(GUARD_DIR, { recursive: true });
    writeFileSync(snap(AGENT_NOLIST), JSON.stringify({ taken: new Date().toISOString(), snapshot: {} }));
    denied(write(path.join(BUG02, 'QA-guardtest-new', 'a.txt'), AGENT_NOLIST));
  });
  it('existing dev evidence is read-only', () => {
    denied(write(path.join(BUG02, 'HARDEN-20261221', 'evidence', 'x.md')));
    denied(bash(`echo x > "${fwd(BUG02)}/HARDEN-20261221/INFO.txt"`));
  });
  it('files directly in qa-runs/bug02, and folders not named QA-*', () => {
    denied(write(path.join(BUG02, 'x.txt')));
    denied(write(path.join(BUG02, 'review', 'x.txt')));
    denied(write(path.join(BUG02, 'QA-', 'x.txt')));
    denied(write(path.join(BUG02, 'QA-..', 'x.txt')));
  });
  it('prefix tricks: bug02-other, bug02QA-', () => {
    denied(write(path.join(WS, 'qa-runs', 'bug02-other', 'QA-x', 'a.txt')));
    denied(write(path.join(WS, 'qa-runs', 'bug02QA-x', 'a.txt')));
  });
  it('path traversal out of a QA folder (file tools)', () => {
    denied(write(`${QA}\\..\\HARDEN-20261221\\INFO.txt`));
    denied(write(`${QA}\\..\\..\\..\\03-VISION-FORGE\\desktop\\electron\\main\\main.ts`));
    denied(write(`${fwd(QA)}/sub/../../../../.claude/hooks/biotensor-qa-guard.mjs`));
  });
  it('path traversal out of a QA folder (shell)', () => {
    denied(bash(`echo x > "${fwd(QA)}/../HARDEN-20261221/INFO.txt"`));
    denied(ps(`Set-Content -Path "${QA}\\..\\..\\..\\AGENTS.md" -Value x`));
  });
  it('existing junction inside a new QA folder pointing outside the Workspace', () => {
    denied(write(path.join(JDIR, 'escape', 'x.txt')));
    denied(bash(`echo x > "${fwd(JDIR)}/escape/x.txt"`));
  });
  it('existing junction inside a new QA folder pointing to the development node_modules', () => {
    denied(write(path.join(JDIR, 'nm', '.vite', 'x.json')));
    denied(bash(`cp a.txt "${fwd(JDIR)}/nm/x.txt"`));
  });
  it('the QA-* folder itself is a junction to production code', () => {
    denied(write(path.join(EVIL, 'package.json')));
    denied(bash(`rm -f "${fwd(EVIL)}/package.json"`));
  });
  it('one allowed path does not let a second, forbidden path through', () => {
    denied(bash(`cp "${fwd(QA)}/a.txt" "${fwd(WS)}/03-VISION-FORGE/desktop/x.ts"`));
    denied(bash(`echo x > "${fwd(QA)}/a.txt"; echo y > "${fwd(WS)}/AGENTS.md"`));
  });
  it('device paths, alternate data streams and 8.3 short names', () => {
    denied(write(`\\\\?\\${QA}\\a.txt`));
    denied(write(`${QA}\\a.txt:hidden`));
    denied(write(path.join(DESKTOP, 'BIOTEN~1', 'qa-runs', 'bug02', 'QA-guardtest', 'a.txt')));
  });
  it('the main repository, Claude configuration and the hook stay protected', () => {
    denied(write(path.join(WS, '03-VISION-FORGE', 'desktop', 'electron', 'main', 'main.ts')));
    denied(write(path.join(WS, '.claude', 'hooks', 'biotensor-qa-guard.mjs')));
    denied(bash(`echo x >> "${fwd(WS)}/.claude/settings.local.json"`));
  });
  it('traversal out of the QA evidence folder is refused too', () => {
    denied(write(`${DESKTOP}\\BIOTENSOR-QA-evidence\\..\\BIOTENSOR-AI-FORGE-Workspace\\AGENTS.md`));
  });
});

describe('Workspace root: no stale hard-coded path, fail closed on a wrong root', () => {
  const repoFile = { file_path: path.join(WS, '03-VISION-FORGE', 'desktop', 'electron', 'main', 'main.ts'), content: 'x' };
  it('CLAUDE_PROJECT_DIR not set: the root comes from the hook location; repository code stays protected', () => {
    denied(run('Write', repoFile, AGENT, 'pre', null));
    denied(run('Bash', { command: `echo x > "${fwd(WS)}/AGENTS.md"` }, AGENT, 'pre', null));
    // the real hook (not a copy under test elsewhere) still allows a new QA folder
    if (!process.env.GUARD_HOOK_UNDER_TEST) allowed(run('Write', { file_path: path.join(QA, 'root.txt'), content: 'x' }, AGENT, 'pre', null));
  });
  it('a root that is not the repository (e.g. the old, renamed Workspace path) refuses every call', () => {
    const old = path.join(DESKTOP, 'BIOTENSOR-Workspace');
    denied(run('Write', { file_path: path.join(old, 'qa-runs', 'bug02', 'QA-x', 'a.txt'), content: 'x' }, AGENT, 'pre', old), /failing closed/);
    denied(run('Bash', { command: 'echo hi' }, AGENT, 'pre', old), /failing closed/);
    denied(run('Write', repoFile, AGENT, 'pre', old), /failing closed/);
  });
});

describe('stop audit: links a script made inside a QA folder of this session are reported', () => {
  it('a junction created inside a new QA-* folder (e.g. by a test script) is a guard violation', () => {
    mkdirSync(STOPDIR);
    junction(path.join(STOPDIR, 'link'), outside);
    const r = run('', {}, AGENT_STOP, 'stop');
    assert.equal(r.code, 2);
    assert.match(r.err, /links \(junction\/symlink\) inside QA run folders: .*QA-guardtest-stop/i);
  });
  it('no such link: the stop audit does not report links', () => {
    unjunction(path.join(STOPDIR, 'link'));
    const r = run('', {}, AGENT_STOP, 'stop');
    assert.doesNotMatch(r.err, /links \(junction\/symlink\)/);
  });
});
