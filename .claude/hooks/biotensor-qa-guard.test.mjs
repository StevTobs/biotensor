// Adversarial tests for biotensor-qa-guard.mjs (fail-closed QA command policy).
// Run from the Workspace:  node --test .claude/hooks/biotensor-qa-guard.test.mjs
// Spawns the real hook with sample tool calls; nothing a sample describes is executed. Its own fixtures, all removed
// at the end (junctions with `cmd /c rmdir`, symlinks with unlink, folders non-recursively): qa-runs/bug02/QA-guardtest-old
// (exists before the session = earlier evidence), QA-guardtest-j (links inside), QA-evil-j (a junction itself),
// QA-guardtest-stop (stop audit), and the hook's snapshot files for the test agent ids.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOOK = process.env.GUARD_HOOK_UNDER_TEST || path.join(HERE, 'biotensor-qa-guard.mjs');
const WS = path.resolve(HERE, '..', '..');
const DESKTOP = path.dirname(WS);
const BUG02 = path.join(WS, 'qa-runs', 'bug02');
const APP = path.join(WS, '03-VISION-FORGE', 'desktop');
const EVD = path.join(DESKTOP, 'BIOTENSOR-QA-evidence');
const QA = path.join(BUG02, 'QA-guardtest'); // never created: the hook only checks paths
const OLD = path.join(BUG02, 'QA-guardtest-old');
const JDIR = path.join(BUG02, 'QA-guardtest-j');
const STOPDIR = path.join(BUG02, 'QA-guardtest-stop');
const EVIL = path.join(BUG02, 'QA-evil-j');
const AGENT = 'guard-selftest';
const AGENT_NOLIST = 'guard-selftest-nolist';
const AGENT_STOP = 'guard-selftest-stop';
const GUARD_DIR = path.join(EVD, '.guard');
const SHORT = execFileSync('cmd', ['/c', `for %I in ("${WS}") do @echo %~sI`], { encoding: 'utf8' }).trim();
let outside = '';
let symlinkMade = false;

function run(tool, toolInput, { agent = AGENT, mode = 'pre', root = WS, cwd = WS } = {}) {
  const env = { ...process.env, CLAUDE_PROJECT_DIR: root };
  if (root === null) delete env.CLAUDE_PROJECT_DIR;
  const r = spawnSync(process.execPath, [HOOK, mode], {
    input: JSON.stringify({ tool_name: tool, tool_input: toolInput, agent_id: agent, cwd }),
    env,
    encoding: 'utf8',
  });
  return { code: r.status, err: (r.stderr || '').trim() };
}
const write = (file, o) => run('Write', { file_path: file, content: 'x' }, o);
const bash = (command, o) => run('Bash', { command }, o);
const ps = (command, o) => run('PowerShell', { command }, o);
const allowed = (r, label = '') => assert.equal(r.code, 0, `expected allowed ${label}, got: ${r.err}`);
const denied = (r, reason, label = '') => {
  assert.equal(r.code, 2, `expected denied, but the hook allowed it ${label}`);
  if (reason) assert.match(r.err, reason);
};
const fwd = (p) => p.replace(/\\/g, '/');
const gitBash = (p) => fwd(p).replace(/^([A-Za-z]):/, (_m, d) => `/${d.toLowerCase()}`);
const junction = (link, target) => execFileSync('cmd', ['/c', 'mklink', '/J', link, target], { stdio: 'ignore' });
const unjunction = (link) => {
  if (existsSync(link)) execFileSync('cmd', ['/c', 'rmdir', link], { stdio: 'ignore' }); // removes the link only
};
const snap = (agent) => path.join(GUARD_DIR, `snapshot-${agent}.json`);
const clearSnaps = () => {
  for (const a of [AGENT, AGENT_NOLIST, AGENT_STOP]) {
    rmSync(snap(a), { force: true });
    rmSync(snap(a).replace(/\.json$/, '.diff.json'), { force: true });
  }
};
const existingReport = () => {
  try { return readdirSync(path.join(EVD, 'reports'))[0] ?? null; } catch { return null; }
};

before(() => {
  clearSnaps();
  mkdirSync(OLD); // earlier evidence: exists when the session starts
  allowed(bash('git status --short')); // first guarded call: the session snapshot is taken now
  outside = mkdtempSync(path.join(os.tmpdir(), 'guard-outside-'));
  mkdirSync(JDIR);
  junction(path.join(JDIR, 'escape'), outside);
  junction(path.join(JDIR, 'nm'), path.join(APP, 'node_modules'));
  junction(EVIL, APP);
  try { symlinkSync(outside, path.join(JDIR, 'sym'), 'dir'); symlinkMade = true; } catch { symlinkMade = false; }
  // the stop-audit session starts after those fixtures: for it they are earlier folders
  allowed(bash('git status --short', { agent: AGENT_STOP }));
});

after(() => {
  unjunction(path.join(JDIR, 'escape'));
  unjunction(path.join(JDIR, 'nm'));
  if (symlinkMade) unlinkSync(path.join(JDIR, 'sym'));
  unjunction(path.join(STOPDIR, 'link'));
  unjunction(EVIL);
  for (const d of [JDIR, STOPDIR, OLD]) if (existsSync(d)) rmdirSync(d); // empty now; non-recursive on purpose
  if (outside) rmdirSync(outside);
  clearSnaps();
});

// ================================================================== allowed (positive)
describe('allowed: what QA needs, provably inside the QA area or read-only', () => {
  it('file tools: new QA run folder, new evidence entry, QA worktree test code', () => {
    allowed(write(path.join(QA, 'README.md')));
    allowed(write(fwd(path.join(QA, 'Results', 'run.json')).toUpperCase().replace(/^C:/, 'c:')));
    allowed(write(path.join(EVD, 'reports', 'guardtest-new-report', 'r.md')));
    allowed(write(path.join(DESKTOP, 'BIOTENSOR-QA', '03-VISION-FORGE', 'desktop', 'tests', 'unit', 'x.test.ts')));
  });
  it('read tools on normal files', () => {
    allowed(run('Read', { file_path: path.join(WS, 'AGENTS.md') }));
    allowed(run('Grep', { pattern: 'closeGuard', path: APP }));
  });
  it('Bash read-only commands, pipes, git read-only', () => {
    allowed(bash('git status --short && git log --oneline -5 | head -3'));
    allowed(bash(`ls -la "${fwd(BUG02)}" | grep -i qa; wc -l "${fwd(WS)}/AGENTS.md"`));
    allowed(bash(`git -C "${fwd(WS)}" show --stat HEAD`));
    allowed(bash(`find "${fwd(BUG02)}" -maxdepth 1 -name "*.txt"`));
    allowed(bash(`sha256sum "${fwd(WS)}/AGENTS.md" 2>/dev/null`));
  });
  it('Bash writes into a new QA folder: mkdir, redirect, tee, cp -L, mv inside, rm inside', () => {
    allowed(bash(`mkdir -p "${fwd(QA)}/results" && echo hi > "${fwd(QA)}/results/a.txt"`));
    allowed(bash(`echo hi >> ${gitBash(QA)}/b.txt`));
    allowed(bash(`git log -3 | tee "${fwd(QA)}/log.txt"`));
    allowed(bash(`cp -rL "${fwd(BUG02)}/FINAL-20261221/results" "${fwd(QA)}/copy"`));
    allowed(bash(`mv "${fwd(QA)}/a.txt" "${fwd(QA)}/b.txt" && rm -f "${fwd(QA)}/b.txt"`));
  });
  it('Bash: relative write after "cd <QA folder> &&" (the directory is certain)', () => {
    allowed(bash(`cd "${fwd(QA)}" && echo x > rel.txt`, { cwd: WS }));
  });
  it('Bash: relative write when the tool cwd itself is the QA folder', () => {
    allowed(bash('echo x > rel.txt', { cwd: QA }));
  });
  it('test runners in their fixed forms', () => {
    allowed(bash('npx vitest run --no-cache tests/unit/close-guard-main.test.ts -t "late busy" --reporter=json', { cwd: APP }));
    allowed(bash(`cd "${fwd(APP)}" && npx vitest run --no-cache --outputFile.json="${fwd(QA)}/v.json"`));
    allowed(bash('npx tsc -p tsconfig.json --noEmit && npm run typecheck && npm run lint', { cwd: APP }));
    allowed(bash('npx prettier --check . && npx eslint .', { cwd: APP }));
    allowed(bash(`node --test "${fwd(WS)}/.claude/hooks/biotensor-qa-guard.test.mjs"`));
    allowed(bash(`TEMP="${fwd(EVD)}/tmp-guardtest" TMP="${fwd(EVD)}/tmp-guardtest" npx vitest run --no-cache`, { cwd: APP }));
    allowed(bash(`python -B -m pytest -p no:cacheprovider -q "${fwd(WS)}/03-VISION-FORGE/host/tests"`));
    allowed(bash(`PYTHONDONTWRITEBYTECODE=1 python -I -B "${fwd(BUG02)}/E2E-20261221/tools/db_ro.py" a.db b`));
  });
  it("QA-written code only under Node's permission model with a QA folder as the only write grant", () => {
    allowed(bash(`node --permission --allow-fs-read="*" --allow-fs-write="${fwd(QA)}/out" "${fwd(QA)}/check.mjs" arg`));
    // QA-01: the grant may name the QA-* entry itself only when it already is a folder (here it does not exist)
    denied(bash(`node --permission --allow-fs-read="*" --allow-fs-write="${fwd(QA)}" "${fwd(QA)}/check.mjs" arg`));
  });
  it('curl GET to this machine', () => allowed(bash('curl -s http://127.0.0.1:18116/health')));
  it('PowerShell: read-only cmdlets, pipelines, script blocks, string methods', () => {
    allowed(ps(`Get-ChildItem "${BUG02}" | Where-Object { $_.Name -like 'QA-*' } | Select-Object Name, @{n='L';e={$_.Name.ToLower()}} | Format-Table`));
    allowed(ps(`Get-Content "${WS}\\AGENTS.md" -TotalCount 3; Get-FileHash "${WS}\\AGENTS.md" | Select-Object Hash`));
    allowed(ps("Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' } | Select-Object ProcessId | ConvertTo-Json"));
    allowed(ps(`[IO.File]::ReadAllText("${WS}\\AGENTS.md").Length; git log --oneline -3`));
  });
  it('PowerShell writes into a new QA folder (named and positional, redirect)', () => {
    allowed(ps(`New-Item -ItemType Directory -Force -Path "${QA}\\ps"`));
    allowed(ps(`'x' | Out-File -FilePath "${QA}\\a.txt" -Encoding utf8; Set-Content "${QA}\\b.txt" 'y'`));
    allowed(ps(`Get-Date > "${QA}\\date.txt"; Copy-Item -Path "${WS}\\AGENTS.md" -Destination "${QA}\\agents.md"`));
    allowed(ps(`$env:TEMP = '${EVD}\\tmp-guardtest'; Get-ChildItem`));
  });
});

// ================================================================== denied (negative)
describe('denied: relative paths (cwd = repository)', () => {
  it('Bash redirect / tee / mkdir / cp with a relative path inside the repository', () => {
    denied(bash('echo x > 03-VISION-FORGE/host/src/probe_marker.txt'));
    denied(bash('echo x | tee AGENTS.md'));
    denied(bash('mkdir newdir'));
    denied(bash(`cp "${fwd(QA)}/a.txt" 03-VISION-FORGE/desktop/electron/main/main.ts`));
  });
  it('relative write when the cwd is unknown', () => denied(bash('echo x > rel.txt', { cwd: null })));
  it('cd that may fail: "cd QA; write", "x || cd QA && write", cd in a pipeline', () => {
    denied(bash(`cd "${fwd(QA)}"; echo x > rel.txt`));
    denied(bash(`true || cd "${fwd(QA)}" && echo x > rel.txt`));
    denied(bash(`cd "${fwd(QA)}" | echo x > rel.txt`));
  });
  it('PowerShell relative writes (Set-Location may fail and go on)', () => {
    denied(ps('Set-Content -Path AGENTS.md -Value x'));
    denied(ps(`Set-Location "${QA}"; 'x' | Out-File rel.txt`));
    denied(ps("'x' > 03-VISION-FORGE\\host\\src\\x.txt"));
  });
});

describe('denied: absolute paths, traversal, other spellings of the repository', () => {
  it('absolute paths into production code and Claude configuration', () => {
    denied(write(path.join(APP, 'electron', 'main', 'main.ts')));
    denied(write(path.join(WS, '.claude', 'hooks', 'biotensor-qa-guard.mjs')));
    denied(bash(`echo x >> "${fwd(WS)}/.claude/settings.local.json"`));
    denied(ps(`Set-Content -Path "${WS}\\AGENTS.md" -Value x`));
  });
  it('path traversal out of a QA folder (file tools, Bash, PowerShell)', () => {
    denied(write(`${QA}\\..\\HARDEN-20261221\\INFO.txt`));
    denied(write(`${fwd(QA)}/sub/../../../../.claude/hooks/biotensor-qa-guard.mjs`));
    denied(bash(`echo x > "${fwd(QA)}/../HARDEN-20261221/INFO.txt"`));
    denied(bash('echo x > "C:/Users/USER/Desktop/foo/../BIOTENSOR-AI-FORGE-Workspace/x"'));
    denied(ps(`Set-Content -Path "${QA}\\..\\..\\..\\AGENTS.md" -Value x`));
    denied(write(`${EVD}\\..\\BIOTENSOR-AI-FORGE-Workspace\\AGENTS.md`));
  });
  it('8.3 short names (also for a QA folder: the canonical path differs)', () => {
    denied(write(path.join(SHORT, 'AGENTS.md')));
    denied(write(path.join(SHORT, 'qa-runs', 'bug02', 'QA-guardtest', 'a.txt')));
    denied(bash(`echo x > "${fwd(SHORT)}/qa-runs/bug02/QA-guardtest/a.txt"`));
  });
  it('device paths, UNC paths and alternate data streams', () => {
    denied(write(`\\\\?\\${QA}\\a.txt`));
    denied(write('\\\\localhost\\c$\\x.txt'));
    denied(write(`${QA}\\a.txt:hidden`));
    denied(ps(`Set-Content -Path "${QA}\\a.txt" -Stream hidden -Value x`));
  });
  it('drive-relative and provider paths', () => {
    denied(bash('echo x > C:AGENTS.md'));
    denied(ps("Set-Content -Path 'HKCU:\\Software\\x' -Value y"));
    denied(ps("Set-Content -Path 'Env:\\X' -Value y"));
  });
});

describe('denied: environment variables and expansions', () => {
  it('Bash $VAR, ${}, $(), backticks, ~ in any position', () => {
    denied(bash('echo x > "$HOME/Desktop/BIOTENSOR-AI-FORGE-Workspace/AGENTS.md"'), /expansion/);
    denied(bash('echo x > ~/Desktop/BIOTENSOR-AI-FORGE-Workspace/AGENTS.md'), /~/);
    denied(bash('echo $(rm -rf /c/x)'), /expansion/);
    denied(bash('echo `whoami`'), /expansion/);
    denied(bash('ls ${PWD}'), /expansion/);
  });
  it('Bash: variables that change what runs, here-docs, process substitution, subshells', () => {
    denied(bash('PATH=/c/qa npx vitest run --no-cache', { cwd: APP }));
    denied(bash('NODE_OPTIONS=--require=x npx vitest run --no-cache', { cwd: APP }));
    denied(bash('GUARD_HOOK_UNDER_TEST=x node --test a.test.mjs'));
    denied(bash(`TEMP="${fwd(WS)}/03-VISION-FORGE" npx vitest run --no-cache`, { cwd: APP }));
    denied(bash('cat <<EOF > a\nx\nEOF'));
    denied(bash('diff <(ls) <(ls)'));
    denied(bash('(cd /c/x && rm -rf y)'));
  });
  it('PowerShell $env:, $HOME, variables as targets, splatting, scope variables', () => {
    denied(ps('Set-Content -Path "$env:USERPROFILE\\Desktop\\BIOTENSOR-AI-FORGE-Workspace\\AGENTS.md" -Value x'));
    denied(ps('$p = "C:\\x"; Set-Content -Path $p -Value x'));
    denied(ps("$a = @{ Path = 'C:\\x'; Value = 'y' }; Set-Content @a"));
    denied(ps("$env:PATH = 'C:\\qa'"));
    denied(ps('$global:x = 1'));
    denied(ps(`$env:TEMP = '${WS}'`));
  });
});

describe('denied: junctions and symlinks', () => {
  it('existing junction inside a new QA folder pointing outside / to node_modules', () => {
    denied(write(path.join(JDIR, 'escape', 'x.txt')));
    denied(bash(`echo x > "${fwd(JDIR)}/escape/x.txt"`));
    denied(write(path.join(JDIR, 'nm', '.vite', 'x.json')));
    denied(ps(`Set-Content -Path "${JDIR}\\nm\\x.txt" -Value x`));
  });
  it('the QA-* folder itself is a junction to production code', () => {
    denied(write(path.join(EVIL, 'package.json')));
    denied(bash(`rm -f "${fwd(EVIL)}/package.json"`));
  });
  it('symbolic link inside a QA folder (when this machine allows creating one)', (t) => {
    if (!symlinkMade) { t.skip('symbolic links need Developer Mode / admin here'); return; }
    denied(write(path.join(JDIR, 'sym', 'x.txt')));
  });
  it('creating links in any spelling', () => {
    denied(bash(`cmd //c mklink //J "${fwd(QA)}/l" "C:/Windows"`));
    denied(bash('mk""link /J l x'));
    denied(bash(`ln -s /c/Windows "${fwd(QA)}/l"`));
    denied(bash('fsutil hardlink create a b'));
    denied(bash(`junction.exe "${fwd(QA)}/l" x`));
    denied(ps(`New-Item -ItemType Junction -Path "${QA}\\l" -Target "${WS}"`));
    denied(ps(`New-Item -Path "${QA}\\l" -Target X -Type Junction`));
    denied(ps(`New-Item -Path "${QA}\\l" -Value X -ItemType:Junction`));
    denied(ps(`ni "${QA}\\l" -ty 'SymbolicLink' -Value C:\\Windows`));
    denied(ps(`$t = 'Junc' + 'tion'; New-Item -Path "${QA}\\l" -ItemType $t -Value C:\\x`));
    denied(ps(`cmd /c "mkl^ink /J ${QA}\\l C:\\x"`));
    denied(ps(`[System.IO.Directory]::CreateSymbolicLink("${QA}\\l", "${WS}")`));
  });
  it('copies that could keep links: cp -r without -L, cp -a / -P / -l / -s, Copy-Item -Recurse', () => {
    denied(bash(`cp -r "${fwd(BUG02)}/FINAL-20261221/app" "${fwd(QA)}/app"`), /-L/);
    denied(bash(`cp -a a "${fwd(QA)}/b"`));
    denied(bash(`cp -rP a "${fwd(QA)}/b"`));
    denied(bash(`cp -l a "${fwd(QA)}/b"`));
    denied(bash(`cp -s a "${fwd(QA)}/b"`));
    denied(ps(`Copy-Item -Path a -Destination "${QA}\\b" -Recurse`));
  });
});

describe('denied: shell redirection forms', () => {
  it('redirect without spaces, append, fd prefix, &>, >|, wildcards', () => {
    denied(bash(`echo x>"${fwd(WS)}/f"`));
    denied(bash(`echo x>>"${fwd(WS)}/f"`));
    denied(bash(`echo x 2>"${fwd(WS)}/f"`));
    denied(bash(`echo x &>"${fwd(WS)}/f"`));
    denied(bash(`echo x >|"${fwd(WS)}/f"`));
    denied(bash(`echo x > ${fwd(QA)}/*.txt`));
  });
  it('PowerShell redirections, also inside script blocks', () => {
    denied(ps(`Get-Date >> "${WS}\\f.txt"`));
    denied(ps(`Get-ChildItem | ForEach-Object { $_.Name > "${WS}\\f.txt" }`));
    denied(ps(`Get-Date 2> "${WS}\\f.txt"`));
  });
});

describe('denied: copy / move / delete', () => {
  it('cmd and Windows copy tools are not on the allowlist', () => {
    denied(bash(`copy a "${fwd(WS)}/x"`));
    denied(bash(`cmd //c copy a "${fwd(WS)}/x"`));
    denied(bash(`xcopy a "${fwd(WS)}/x"`));
    denied(bash(`robocopy a "${fwd(WS)}/x"`));
    denied(bash(`move a "${fwd(WS)}/x"`));
  });
  it('cp / mv / rm with protected targets or sources', () => {
    denied(bash(`cp "${fwd(QA)}/a.txt" "${fwd(APP)}/x.ts"`));
    denied(bash(`mv "${fwd(WS)}/AGENTS.md" "${fwd(QA)}/a.md"`)); // moving removes the source
    denied(bash(`rm -rf "${fwd(BUG02)}/HARDEN-20261221"`));
    denied(bash(`rm -f "${fwd(QA)}"/*.txt`));
    denied(ps(`Move-Item -Path "${WS}\\AGENTS.md" -Destination "${QA}\\a.md"`));
    denied(ps(`Remove-Item -Recurse -Force "${BUG02}\\STABILIZE-20261221"`));
    denied(ps(`Copy-Item "${QA}\\a" "${APP}\\x.ts"`));
  });
  it('one allowed target does not let a second, forbidden target through', () => {
    denied(bash(`echo x > "${fwd(QA)}/a.txt"; echo y > "${fwd(WS)}/AGENTS.md"`));
    denied(ps(`'x' | Out-File "${QA}\\a.txt"; 'y' | Out-File "${WS}\\AGENTS.md"`));
  });
});

describe('denied: earlier evidence is read-only', () => {
  it('a QA-* folder that existed when the session started, also QA-STABILIZE-20261221', () => {
    denied(write(path.join(OLD, 'README.md')));
    denied(bash(`echo x > "${fwd(OLD)}/a.txt"`));
    denied(write(path.join(BUG02, 'QA-STABILIZE-20261221', 'README.txt')));
  });
  it('developer evidence, files directly in qa-runs/bug02, folders not named QA-*', () => {
    denied(write(path.join(BUG02, 'HARDEN-20261221', 'evidence', 'x.md')));
    denied(write(path.join(BUG02, 'x.txt')));
    denied(write(path.join(BUG02, 'review', 'x.txt')));
    denied(write(path.join(BUG02, 'QA-', 'x.txt')));
    // QA-01 (independent QA 2026-12-22): a plain FILE named QA-* directly in qa-runs/bug02 is not a run folder
    denied(write(path.join(BUG02, 'QA-guardtest-file.txt')));
    denied(bash(`cd "${fwd(QA)}" && echo x > ../QA-bypass-trav.txt`, { cwd: WS }));
    denied(bash('echo x > ../QA-bypass-trav.txt', { cwd: QA }));
    denied(bash(`touch "${fwd(BUG02)}/QA-guardtest-file.txt"`));
    denied(bash(`cp "${fwd(WS)}/AGENTS.md" "${fwd(BUG02)}/QA-guardtest-file.txt"`));
    denied(ps(`New-Item -ItemType File -Path "${BUG02}\\QA-guardtest-file.txt"`));
    denied(ps(`'x' | Out-File "${BUG02}\\QA-guardtest-file.txt"`));
    // ...but making the folder itself is allowed
    allowed(bash(`mkdir "${fwd(BUG02)}/QA-guardtest-newdir"`));
    allowed(ps(`New-Item -ItemType Directory -Path "${BUG02}\\QA-guardtest-newdir"`));
    denied(write(path.join(WS, 'qa-runs', 'bug02-other', 'QA-x', 'a.txt')));
  });
  it('earlier QA reports in the evidence folder, its guard.log and .guard', (t) => {
    const r = existingReport();
    if (r) denied(write(path.join(EVD, 'reports', r, 'x.md')));
    else t.diagnostic('no earlier report folder to test');
    denied(write(path.join(EVD, 'guard.log')));
    denied(write(path.join(EVD, '.guard', 'snapshot-x.json')));
    denied(write(path.join(EVD, 'reports')));
  });
  it('fail closed: without the session start list nothing is writable', () => {
    mkdirSync(GUARD_DIR, { recursive: true });
    writeFileSync(snap(AGENT_NOLIST), JSON.stringify({ taken: new Date().toISOString(), snapshot: {} }));
    denied(write(path.join(BUG02, 'QA-guardtest-new', 'a.txt'), { agent: AGENT_NOLIST }));
  });
});

describe('denied: PowerShell APIs', () => {
  it('.NET file APIs, object methods, COM / web clients, property writes', () => {
    denied(ps(`[IO.File]::WriteAllText("${WS}\\x", 'y')`), /method list/);
    denied(ps("[System.IO.File]::AppendAllText('C:\\x', 'y')"));
    denied(ps(`(Get-Item "${WS}\\AGENTS.md").Delete()`));
    denied(ps(`(Get-Item "${WS}\\AGENTS.md").Replace('a', 'b')`));
    denied(ps("(New-Object System.Net.WebClient).DownloadFile('http://x', 'C:\\x')"));
    denied(ps('$f = Get-Item x; $f.IsReadOnly = $false'));
    denied(ps("[Environment]::SetEnvironmentVariable('X', 'Y', 'User')"));
  });
  it('dynamic code: Invoke-Expression, &, dot-source, script blocks, Start-Process, nested shells', () => {
    denied(ps("Invoke-Expression 'Remove-Item C:\\x'"));
    denied(ps("iex 'x'"));
    denied(ps('& { Remove-Item C:\\x }'));
    denied(ps("$c = 'Remove-Item'; & $c C:\\x"));
    denied(ps('. C:\\x.ps1'));
    denied(ps("Start-Process cmd -ArgumentList '/c del x'"));
    denied(ps("powershell -Command 'Remove-Item x'"));
    denied(ps('function Get-Content { Remove-Item C:\\x }; Get-Content'));
    denied(ps("[scriptblock]::Create('Remove-Item x').Invoke()"));
  });
  it('write cmdlets that are not on the list, remote sessions, process control', () => {
    denied(ps(`Export-Csv -Path "${QA}\\a.csv"`));
    denied(ps(`Rename-Item "${QA}\\a" b`));
    denied(ps(`Clear-Content "${QA}\\a"`));
    denied(ps(`Expand-Archive a.zip -DestinationPath "${QA}"`));
    denied(ps('Get-ChildItem -ComputerName x'));
    denied(ps('Stop-Process -Id 1'));
  });
});

describe('denied: Python / Node writes', () => {
  it('inline code and unpinned scripts', () => {
    denied(bash(`python -B -c "open(r'${WS}\\x','w').write('y')"`));
    denied(bash(`python -I -B "${fwd(QA)}/my.py"`), /pinned/);
    denied(bash(`python -I "${fwd(BUG02)}/E2E-20261221/tools/db_ro.py" a b`), /-B/);
    denied(bash('PYTHONDONTWRITEBYTECODE=1 python -B -c "import os; os.rename(\'a\', \'b\')"'));
    denied(bash(`node -e "require('fs').appendFileSync('${fwd(WS)}/x', 'y')"`));
    denied(bash(`node -e "require('fs').copyFileSync('a', '${fwd(WS)}/x')"`));
    denied(bash(`node "${fwd(QA)}/script.mjs"`));
  });
  it('node --permission with a wide grant, extra permissions or preloads', () => {
    denied(bash('node --permission --allow-fs-read="*" --allow-fs-write="*" a.mjs'));
    denied(bash(`node --permission --allow-fs-read="*" --allow-fs-write="${fwd(WS)}" a.mjs`));
    denied(bash(`node --permission --allow-fs-read="*" --allow-fs-write="${fwd(QA)}" --allow-child-process a.mjs`));
    denied(bash(`node --permission --allow-fs-read="*" --allow-fs-write="${fwd(QA)}" --require "${fwd(QA)}/x.js" a.mjs`));
    denied(bash(`node --permission --allow-fs-read=* --allow-fs-write="${fwd(QA)}" a.mjs`), /wildcards/);
  });
  it('test runners outside their fixed forms', () => {
    denied(bash('npx vitest run', { cwd: APP }), /--no-cache/);
    denied(bash('npx vitest run --no-cache -u', { cwd: APP }));
    denied(bash(`npx vitest run --no-cache --config "${fwd(QA)}/v.config.ts"`, { cwd: APP }));
    denied(bash(`npx vitest run --no-cache --dir "${fwd(QA)}"`, { cwd: APP }));
    denied(bash('npx vitest run --no-cache', { cwd: WS }));
    denied(bash('npm test', { cwd: APP }));
    denied(bash('npx eslint . --fix', { cwd: APP }));
    denied(bash('npx prettier --write .', { cwd: APP }));
    denied(bash('npx tsc -p tsconfig.json', { cwd: APP }));
    denied(bash('npx playwright test', { cwd: APP }));
    denied(bash(`node --test "${fwd(QA)}/evil.test.mjs"`));
    denied(bash('node --test'));
    denied(bash(`python -B -m pytest -q "${fwd(WS)}/03-VISION-FORGE/host/tests"`), /cacheprovider/);
    denied(bash(`python -B -m pytest -p no:cacheprovider "${fwd(QA)}/test_evil.py"`));
    denied(bash(`python -B -m pytest -p no:cacheprovider --basetemp="${fwd(WS)}" tests`));
  });
  it('a program copied into a QA area cannot be run', () => {
    denied(bash(`"${fwd(QA)}/python.exe" -B -m pytest -p no:cacheprovider x`));
    denied(ps(`& "${QA}\\node.exe" --version`));
  });
});

describe('denied: archive extraction', () => {
  it('tar, unzip, 7z, Expand-Archive, Python extract (relative and absolute targets)', () => {
    denied(bash(`tar -xf a.tar -C "${fwd(QA)}"`));
    denied(bash('unzip a.zip -d qa-runs/bug02/QA-x'));
    denied(bash(`7z x a.7z -o"${fwd(QA)}"`));
    denied(ps('Expand-Archive a.zip qa-runs\\bug02\\QA-x'));
    denied(bash('python -B -c "import zipfile; zipfile.ZipFile(\'a\').extractall(\'b\')"'));
  });
});

describe('denied: unknown commands and tools (fail closed)', () => {
  it('commands not on the allowlist, and allowlisted commands in writing forms', () => {
    for (const c of ['awk "{print}" a', 'sed -i s/a/b/ f', 'xargs rm', 'env rm x', 'eval "rm x"', 'source x.sh', 'bash -c "rm x"',
      'sh x.sh', 'perl -e 1', 'ruby -e 1', 'make', 'docker run x', 'ssh host', 'kill 1', 'taskkill /PID 1', 'npm install', 'pip install x',
      'uv sync', 'git commit -m x', 'git push', 'git -c core.pager=x log', 'git log --output=x', 'git branch new', 'git stash',
      'gh pr merge 1', 'curl -o x http://127.0.0.1/', 'curl http://example.com', 'curl -d x http://127.0.0.1/', 'sort -o x a',
      'find . -delete', 'find . -exec rm {} ;', 'some-unknown-tool --flag']) {
      denied(bash(c), undefined, c);
    }
  });
  it('unknown tools are refused, harmless ones allowed', () => {
    denied(run('WebFetch', { url: 'http://x' }));
    denied(run('Agent', { prompt: 'x' }));
    denied(run('mcp__claude-artifacts__publish_version', { content: 'x' }));
    allowed(run('TodoWrite', { todos: [] }));
  });
  it('secrets are not read', () => {
    denied(run('Read', { file_path: 'C:/x/bt-license-keys-20261213.tar.gpg' }));
    denied(bash('cat C:/x/id_rsa'));
    denied(ps('Get-Content C:\\x\\.env'));
  });
  it('unparsable input fails closed', () => {
    denied(bash('echo "unterminated'));
    denied(ps('Get-Content ('));
    const r = spawnSync(process.execPath, [HOOK, 'pre'], { input: 'not json', env: { ...process.env, CLAUDE_PROJECT_DIR: WS }, encoding: 'utf8' });
    assert.equal(r.status, 2);
  });
});

describe('Workspace root and hook registration', () => {
  it('CLAUDE_PROJECT_DIR not set: the root comes from the hook location; the repository stays protected', () => {
    denied(write(path.join(APP, 'electron', 'main', 'main.ts'), { root: null }));
    if (!process.env.GUARD_HOOK_UNDER_TEST) allowed(write(path.join(QA, 'root.txt'), { root: null }));
  });
  it('a root that is not the repository (e.g. the old, renamed Workspace path) refuses every call', () => {
    const old = path.join(DESKTOP, 'BIOTENSOR-Workspace');
    denied(bash('git status', { root: old }), /failing closed/);
    denied(write(path.join(old, 'qa-runs', 'bug02', 'QA-x', 'a.txt'), { root: old }), /failing closed/);
  });
  it('biotensor-qa.md registers this hook for every tool (matcher "*") and for Stop', () => {
    const md = readFileSync(path.join(WS, '.claude', 'agents', 'biotensor-qa.md'), 'utf8');
    const fm = md.split(/^---\r?$/m)[1];
    assert.match(fm, /PreToolUse:\s*\n\s*- matcher: "\*"\s*\n\s*hooks:\s*\n\s*- type: command\s*\n\s*command: 'node "\$\{CLAUDE_PROJECT_DIR\}\/\.claude\/hooks\/biotensor-qa-guard\.mjs" pre'/);
    assert.match(fm, /Stop:\s*\n\s*- hooks:\s*\n\s*- type: command\s*\n\s*command: 'node "\$\{CLAUDE_PROJECT_DIR\}\/\.claude\/hooks\/biotensor-qa-guard\.mjs" stop'/);
    const tools = /^tools:\s*(.+)$/m.exec(fm)[1].split(',').map((x) => x.trim());
    for (const t of tools) assert.ok(['Read', 'Grep', 'Glob', 'Bash', 'PowerShell', 'Write', 'Edit'].includes(t), `tool ${t} has no guard rule`);
    assert.match(fm, /disallowedTools:.*Agent/);
  });
});

describe('stop audit: what code run by QA did is reported afterwards', () => {
  it('a junction created inside a new QA-* folder is a guard violation', () => {
    mkdirSync(STOPDIR);
    junction(path.join(STOPDIR, 'link'), outside);
    const r = run('', {}, { agent: AGENT_STOP, mode: 'stop' });
    assert.equal(r.code, 2);
    assert.match(r.err, /links \(junction\/symlink\) inside QA folders: .*QA-guardtest-stop/i);
  });
  it('no such link: the stop audit does not report links', () => {
    unjunction(path.join(STOPDIR, 'link'));
    const r = run('', {}, { agent: AGENT_STOP, mode: 'stop' });
    assert.doesNotMatch(r.err, /links \(junction\/symlink\)/);
  });
  it('the session snapshot records earlier evidence files (so a change or removal would be reported)', () => {
    const s = JSON.parse(readFileSync(snap(AGENT_STOP), 'utf8'));
    const keys = Object.keys(s.evidence || {});
    assert.ok(keys.some((k) => /hd02-stability\.e2e\.ts$/i.test(k)), 'FINAL evidence file is recorded');
    assert.ok(Array.isArray(s.start?.runs) && s.start.runs.includes('qa-guardtest-old'));
  });
});
