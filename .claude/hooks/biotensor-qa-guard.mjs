#!/usr/bin/env node
// Guard for the biotensor-qa subagent. Wired in .claude/agents/biotensor-qa.md as frontmatter hooks, so it runs
// only while that subagent runs. It stops mistakes; it is not a sandbox against a deliberate bypass.
//   node biotensor-qa-guard.mjs pre   -> PreToolUse  (exit 2 + stderr = the call is refused)
//   node biotensor-qa-guard.mjs stop  -> SubagentStop (checks the QA worktree for changed production files)
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The Workspace root: CLAUDE_PROJECT_DIR, else the folder this hook lives in (<root>/.claude/hooks). No hard-coded
// path (the Workspace was renamed once; a stale fallback would protect a folder that no longer exists = fail open).
// If the root is not the BIOTENSOR repository (no .git or AGENTS.md), every PreToolUse call is refused (see main).
const MAIN_REPO = path.resolve(process.env.CLAUDE_PROJECT_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..'));
const ROOT_OK = existsSync(path.join(MAIN_REPO, '.git')) && existsSync(path.join(MAIN_REPO, 'AGENTS.md'));
const QA_WORKTREE = path.resolve(MAIN_REPO, '..', 'BIOTENSOR-QA');
const QA_EVIDENCE = path.resolve(MAIN_REPO, '..', 'BIOTENSOR-QA-evidence');
// Owner-approved 2026-12-21 (BUG-02 stabilization): QA evidence may also go inside the Workspace, but only in NEW
// run folders named QA-* directly under qa-runs/bug02/ (existing dev evidence there stays read-only), and only when
// the canonical path (.. resolved, junctions/symlinks followed) is still inside that folder.
const QA_RUNS_BUG02 = path.join(MAIN_REPO, 'qa-runs', 'bug02');

/** Lower-case, forward slashes, no trailing slash; /c/x (Git Bash) -> c:/x. */
function norm(p) {
  let s = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const m = /^\/([a-z])\/(.*)$/.exec(s);
  if (m) s = `${m[1]}:/${m[2]}`;
  return s;
}

/** Absolute path with . and .. resolved (no file system access); Git Bash /c/x accepted. '' if not a plain path. */
function lexical(p) {
  let s = String(p || '').replace(/\\/g, '/');
  const m = /^\/([a-zA-Z])\/(.*)$/.exec(s);
  if (m) s = `${m[1]}:/${m[2]}`;
  // only plain drive paths: no UNC / device paths (\\?\, \\.\), no alternate data streams or other ':' tricks
  if (!/^[a-zA-Z]:\//.test(s) || s.slice(2).includes(':') || s.startsWith('//')) return '';
  return norm(path.win32.resolve(s));
}

/** lexical() with every existing part resolved on disk (junctions, symlinks, 8.3 names); '' if it cannot be. */
function canonical(p) {
  const lex = lexical(p);
  if (!lex) return '';
  let head = lex;
  const tail = [];
  for (;;) {
    try {
      const real = norm(realpathSync.native(head));
      return tail.length ? `${real}/${tail.join('/')}` : real;
    } catch {
      const parent = path.posix.dirname(head);
      if (parent === head) return '';
      tail.unshift(path.posix.basename(head));
      head = parent;
    }
  }
}

/** QA-* run folders that already existed when this QA session started: earlier evidence, read-only. */
let preexistingRunFolders = null;
function listRunFolders() {
  try {
    return readdirSync(QA_RUNS_BUG02).map((n) => n.toLowerCase()).filter((n) => n.startsWith('qa-'));
  } catch {
    return [];
  }
}

/** True when `raw` is a path inside a QA-* run folder under qa-runs/bug02, both as written and on disk. */
function inQaRunFolder(raw) {
  const root = lexical(QA_RUNS_BUG02);
  const lex = lexical(raw);
  if (!root || !lex || !lex.startsWith(`${root}/`)) return false;
  const first = lex.slice(root.length + 1).split('/')[0];
  if (!/^qa-[a-z0-9][a-z0-9._-]*$/.test(first) || first.endsWith('.')) return false;
  // a run folder of an earlier session is evidence: never written again (fail closed if the start list is unknown)
  if (!preexistingRunFolders || preexistingRunFolders.includes(first)) return false;
  // On disk the path must be exactly what it says: no junction, symlink or 8.3 alias anywhere along it (this also
  // checks that qa-runs/bug02 and the QA-* folder themselves are real folders, not links to somewhere else).
  return canonical(raw) === lex;
}
const N = { main: norm(MAIN_REPO), qa: norm(QA_WORKTREE), ev: norm(QA_EVIDENCE) };
const within = (file, dir) => file === dir || file.startsWith(`${dir}/`);

/** A path (relative to the QA worktree) that is test code: test folders and test files only. */
function isTestPath(rel) {
  if (/(^|\/)(node_modules|\.venv|dist|dist-electron|release|\.git|\.github)(\/|$)/.test(rel)) return false;
  return /(^|\/)(tests?|e2e|__tests__)\//.test(rel)
    || /\.(test|spec|e2e)\.[cm]?[jt]sx?$/.test(rel)
    || /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(rel);
}

function log(line) {
  try {
    mkdirSync(QA_EVIDENCE, { recursive: true });
    appendFileSync(path.join(QA_EVIDENCE, 'guard.log'), `${new Date().toISOString()} ${line}\n`, 'utf8');
  } catch { /* logging must never decide the outcome */ }
}

function deny(reason) {
  log(`DENY ${reason}`);
  process.stderr.write(`biotensor-qa guard: ${reason}\n`);
  process.exit(2);
}

// ------------------------------------------------------------------ file tools

function checkFile(input) {
  const raw = input.file_path || input.notebook_path || input.path;
  if (!raw) deny('no file path given');
  if (inQaRunFolder(raw)) return;
  // `..` is resolved before any area check, so a path cannot climb out of an allowed folder
  const file = lexical(raw) || norm(raw);
  if (within(file, N.ev)) return;
  if (within(file, N.qa)) {
    const rel = file.slice(N.qa.length + 1);
    if (isTestPath(rel)) return;
    deny(`"${rel}" is not test code. QA may change only test folders/files in the QA worktree `
      + `(tests/, e2e/, test_*.py, *.test.ts, conftest.py) or write to ${QA_EVIDENCE}. `
      + 'Report the production change that is needed instead of making it.');
  }
  deny(`writing outside the QA area is not allowed: ${file}. Allowed: test code in ${QA_WORKTREE}, `
    + `anything in ${QA_EVIDENCE}, and new run folders ${path.join(QA_RUNS_BUG02, 'QA-<name>')}\\ made in this session `
    + '(canonical path checked; existing evidence in qa-runs\\bug02, also earlier QA-* folders, is read-only).');
}

// ------------------------------------------------------------------ shell tools

const WRITE_VERB = /(^|[\s;&|(])(>>?|tee|sed\s+-i|perl\s+-[a-z]*i|rm|rmdir|mv|cp|mkdir|touch|truncate|ln|del|erase|ri|set-content|add-content|out-file|remove-item|move-item|copy-item|new-item|rename-item|clear-content)(?=[\s"'(]|$)|writefile|write_text|write_bytes|shutil\.|os\.remove|unlink\(|open\([^)]*['"][wa]/i;

function segments(cmd) {
  return cmd.split(/\r?\n|;|&&|\|\||\|/).map((s) => s.trim()).filter(Boolean);
}

/** Tokens after the git executable in one command segment, or null if the segment is not a git call. */
function gitTokens(seg) {
  const m = /(?:^|[\s"'&(])git(?:\.exe)?["']?\s+(.*)$/i.exec(seg);
  if (!m) return null;
  return m[1].match(/"[^"]*"|'[^']*'|\S+/g) || [];
}

const GIT_FORBIDDEN = new Set(['commit', 'push', 'merge', 'rebase', 'cherry-pick', 'revert', 'tag', 'reset', 'stash',
  'am', 'apply', 'clean', 'restore', 'switch', 'pull', 'fetch', 'filter-branch', 'filter-repo', 'update-ref',
  'gc', 'prune', 'notes', 'replace', 'rm', 'mv', 'add', 'init', 'clone', 'submodule', 'lfs', 'remote']);

function checkGit(seg) {
  const t = gitTokens(seg);
  if (!t) return;
  // skip global options (-C <dir>, -c k=v, --git-dir=...) to find the subcommand
  let i = 0;
  while (i < t.length && t[i].startsWith('-')) i += (t[i] === '-C' || t[i] === '-c') ? 2 : 1;
  const sub = (t[i] || '').toLowerCase();
  const rest = t.slice(i + 1).map((x) => x.toLowerCase());
  if (GIT_FORBIDDEN.has(sub)) deny(`"git ${sub}" is not allowed for QA (no commit, push, merge or history/file changes).`);
  if (sub === 'config' && !rest.some((x) => ['--get', '--get-all', '--list', '-l', '--show-origin'].includes(x))) {
    deny('git config may only be read (--get / --list).');
  }
  if (sub === 'branch' && rest.some((x) => /^-(d|D|m|M|c|C|f)$|^--(delete|move|copy|force)$/i.test(x) || !x.startsWith('-'))) {
    deny('git branch may only list branches.');
  }
  if (sub === 'worktree' && !['list'].includes(rest[0])) deny('git worktree: QA may only list worktrees.');
  if (sub === 'checkout') {
    const target = norm(t.slice(0, i).includes('-C') ? t[t.indexOf('-C') + 1].replace(/^["']|["']$/g, '') : process.cwd());
    if (!within(target, N.qa)) deny('git checkout is allowed only in the QA worktree (use git -C <QA worktree>).');
    if (!rest.includes('--detach') || rest.some((x) => ['-b', '-B', '-f', '--force', '--', '.', '-p', '--patch', '--orphan'].includes(x))) {
      deny('git checkout: QA may only run "git -C <QA worktree> checkout --detach <commit>".');
    }
  }
}

function checkGh(seg) {
  const m = /(?:^|[\s"'&(])gh(?:\.exe)?\s+(\S+)\s*(\S*)/i.exec(seg);
  if (!m) return;
  const [group, action] = [m[1].toLowerCase(), m[2].toLowerCase()];
  const readOnly = (['run', 'pr'].includes(group) && ['list', 'view', 'diff', 'checks'].includes(action))
    || (group === 'auth' && action === 'status');
  if (!readOnly) deny(`"gh ${group} ${action}" is not allowed for QA (read-only gh run/pr list|view|diff|checks only).`);
}

// Links (junction / symlink / hard link) can turn an allowed path into a way out after the path check ran, e.g. in
// the same command: `mklink /J QA-x\\l C:\\...\\src && echo x > QA-x\\l\\f`. QA never needs to create one, so every
// way to create a link is refused (fail closed), and archive extraction (which can create links) into the repo too.
const LINK_CREATION = [
  /\bmklink\b/,
  /\bfsutil(\.exe)?\s+(hardlink|reparsepoint)\b/,
  /\bnew-item\b[^;|&]*-itemtype\s+['"]?(junction|symboliclink|hardlink)\b/,
  /\b(ni|new-item)\b[^;|&]*\s-i(temtype)?\s+['"]?(junction|symboliclink|hardlink)\b/,
  /(^|[\s;&|(])ln(\.exe)?\s/,
  /\bcreate(symbolic|hard)link\b|\bcreatejunction\b|\bcreatesymboliclink\b/,
  /\bos\.(symlink|link)\s*\(|\b_winapi\b|\bpathlib\b[^\n]*\.(symlink_to|hardlink_to|link_to)\s*\(|\.(symlink_to|hardlink_to)\s*\(/,
  /\bfs(\.promises)?\.(symlink|link)(sync)?\s*\(|\bsymlinksync\b|\blinksync\b/,
  /\bjunction(64)?(\.exe)?\s/,
];
const ARCHIVE_EXTRACT = /\btar(\.exe)?\s+(-?[a-z]*x|--extract)|\bexpand-archive\b|\bunzip\b|\b7z(a|r)?(\.exe)?\s+[xe]\b|extractall\s*\(|\bzipfile\b/;

function checkShell(cmd) {
  const c = cmd.toLowerCase();
  for (const re of LINK_CREATION) {
    if (re.test(c)) deny('creating junctions, symbolic or hard links is not allowed for QA (they can redirect writes out of '
      + 'the allowed folders). Use plain folders and copies instead.');
  }
  if (ARCHIVE_EXTRACT.test(c) && norm(c).includes(N.main)) {
    deny('extracting archives into the main repository is not allowed for QA (archives can contain links).');
  }
  // writes we can ignore when looking for write verbs: stderr/stdout redirects to null devices
  const cw = c.replace(/\d?>&\d/g, ' ').replace(/\d?>>?\s*(\/dev\/null|\$null|nul)\b/g, ' ');
  const cwPaths = norm(cw);

  for (const seg of segments(cmd)) { checkGit(seg); checkGh(seg); }

  const rules = [
    [/(^|[\s;&|(])(ssh|scp|sftp|rsync|plink|pscp|ftp)(\.exe)?(\s|$)/, 'remote shells and file copy to servers are not allowed (no deploy).'],
    [/(^|[\s/\\])deploy[\w.-]*\.(sh|ps1|py|bat|cmd)\b|npm\s+run\s+(deploy|release|publish)\b/, 'deploy and release scripts are not allowed for QA.'],
    [/\bdocker(\.exe)?\s+(?!ps\b|images\b|version\b|info\b)/, 'docker is not allowed for QA (only docker ps / images / version / info).'],
    [/\b(npm|pnpm|yarn)\s+(publish|install|i|ci|add|uninstall|remove|update|upgrade|link)\b/, 'installing or publishing packages needs the owner\'s approval: report it instead.'],
    [/\bpip3?(\.exe)?\s+(install|uninstall|download)\b|-m\s+pip\s+(install|uninstall)\b|\buv\s+(add|remove|sync|lock|pip\s+(install|uninstall|sync)|tool\s+install|python\s+install)\b/, 'installing Python packages needs the owner\'s approval: report it instead.'],
    [/\b(winget|choco|scoop)\s+(install|upgrade|uninstall)\b|install-module\b|install-package\b/, 'installing software needs the owner\'s approval.'],
    [/playwright\s+install\b|npx\s+(-y|--yes)\b/, 'downloading browsers or packages needs the owner\'s approval.'],
    [/\.gpg\b|biotensor-keys|license-keys|\.pem\b|\.pfx\b|id_rsa|id_ed25519/, 'keys and encrypted secret files are off-limits for QA.'],
  ];
  for (const [re, reason] of rules) if (re.test(c)) deny(reason);

  // uploads / non-GET requests to anything but this machine
  if (/\bcurl(\.exe)?\b|\bwget\b|invoke-webrequest|invoke-restmethod|\biwr\b/.test(c)
      && /(\s-x\s*(post|put|patch|delete)|--data|\s-d\s|\s-f\s|--form|--upload-file|-method\s+(post|put|patch|delete)|\s-body\s|-infile\s)/.test(c)
      && !/(localhost|127\.0\.0\.1|\[::1\])/.test(c)) {
    deny('sending data to outside services is not allowed (customer data and datasets never leave this machine).');
  }

  // write-like commands that touch protected places
  if (WRITE_VERB.test(cw)) {
    // paths inside a QA-* run folder under qa-runs/bug02 are allowed (each one checked on disk); any other
    // mention of the main repository below is still refused
    let rest = cwPaths;
    const prefixes = [`${N.main}/qa-runs/bug02/`, `${N.main.replace(/^([a-z]):/, '/$1')}/qa-runs/bug02/`];
    for (const prefix of prefixes) {
      let at = rest.indexOf(prefix);
      while (at !== -1) {
        const token = /^[^\s"'`;|&<>()]+/.exec(rest.slice(at))[0];
        if (!inQaRunFolder(token)) {
          deny(`"${token}" is not inside a QA-* run folder of ${QA_RUNS_BUG02} on disk `
            + '(.. and junctions are resolved; existing evidence there is read-only).');
        }
        rest = `${rest.slice(0, at)} ${rest.slice(at + token.length)}`;
        at = rest.indexOf(prefix);
      }
    }
    const cwPathsLeft = rest;
    const protectedPlaces = [
      [N.main, 'the main repository (development checkout)'],
      [`${N.main.replace(/^([a-z]):/, '/$1')}`, 'the main repository (development checkout)'],
      ['appdata/roaming/biotensor', 'real Vision Forge user data'],
      ['appdata/local/biotensor', 'real Vision Runtime user data'],
      ['%appdata%', 'real user data'], ['$env:appdata', 'real user data'], ['$appdata', 'real user data'],
      ['%localappdata%', 'real user data'], ['$env:localappdata', 'real user data'], ['$localappdata', 'real user data'],
      ['documents/biotensor', 'real Vision Forge projects'],
      ['.claude/', 'Claude configuration'], ['settings.json', 'configuration files'],
      ['/.venv', 'the shared Python environments'], ['site-packages', 'the shared Python environments'],
      [`${N.main}/03-vision-forge/desktop/node_modules`, 'the development node_modules'],
      [`${N.main}/04-vision-runtime/player/node_modules`, 'the development node_modules'],
    ];
    for (const [needle, what] of protectedPlaces) {
      if (needle && cwPathsLeft.includes(needle)) deny(`commands that write, move or delete files in ${what} are not allowed for QA.`);
    }
  }

  // the .venv folders are junctions to the development environments: Python must not write bytecode into them
  if ((/\.venv[\\/]+scripts[\\/]+python|(^|[\s;&|(])(python3?|py|pytest)(\.exe)?\s|npx\s+playwright\s+test/.test(c))
      && !/pythondontwritebytecode\s*=\s*['"]?1/.test(c)) {
    deny('set PYTHONDONTWRITEBYTECODE=1 on every Python, pytest and Playwright command: the .venv folders are '
      + 'shared with development and must not be written to.');
  }

  // runtime CLI must write to scratch, never to the real LOCALAPPDATA
  if (/biotensor_runtime/.test(c) && /\s(run|serve|package|install|import)\b/.test(c) && !/--data-dir/.test(c)) {
    deny('run the Vision Runtime CLI with --data-dir <scratch folder>; its default is the real user data folder.');
  }
  // the desktop app must use throwaway profile and projects folders
  if (/(npm\s+(run\s+)?(start|dev)\b|(^|[\s/\\])electron(\.exe|\.cmd)?\s)/.test(c)
      && !(/bt_forge_user_data_dir/.test(c) && /bt_forge_projects_dir/.test(c))) {
    deny('start Vision Forge only with BT_FORGE_USER_DATA_DIR and BT_FORGE_PROJECTS_DIR set to throwaway folders '
      + '(Playwright tests already do this).');
  }
}

// ------------------------------------------------------------------ snapshot of protected places
// Shell commands can run scripts (tests are code), and those writes are invisible to PreToolUse. So the guard records
// the protected places at the subagent's first guarded call and compares them when it stops: any change is reported.

const HOME = os.homedir();
const APPDATA = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const SNAP_DIR = path.join(QA_EVIDENCE, '.guard');

/** path -> "size:mtime" for every entry under dir, at most `depth` levels deep (dirs record their own mtime). */
function walk(dir, depth, out, skip = () => false) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (skip(p, e)) continue;
    try {
      const s = statSync(p);
      out[p] = `${e.isDirectory() ? 'd' : s.size}:${Math.round(s.mtimeMs)}`;
      if (e.isDirectory() && !e.isSymbolicLink() && depth > 1) walk(p, depth - 1, out, skip);
    } catch { /* vanished while walking */ }
  }
  return out;
}

function git(args) {
  try { return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); } catch (e) { return `ERR ${e.message}`; }
}

function takeSnapshot() {
  const s = {};
  // main repository: working tree changes (with timestamps) and every ref (branches, tags, remotes)
  for (const line of git(['-C', MAIN_REPO, 'status', '--porcelain=v1', '--untracked-files=all']).split('\n').filter(Boolean)) {
    const rel = line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop();
    let st = 'gone';
    try { const x = statSync(path.join(MAIN_REPO, rel)); st = `${x.size}:${Math.round(x.mtimeMs)}`; } catch { /* deleted */ }
    s[`repo-status:${rel}`] = `${line.slice(0, 2)}:${st}`;
  }
  s['repo-head'] = git(['-C', MAIN_REPO, 'rev-parse', 'HEAD']).trim();
  for (const line of git(['-C', MAIN_REPO, 'for-each-ref', '--format=%(refname) %(objectname)']).split('\n').filter(Boolean)) {
    const [ref, sha] = line.split(' ');
    s[`ref:${ref}`] = sha;
  }
  // real user data: Vision Forge profile, Runtime data, projects folder (project.db + folder entries)
  const tag = (prefix, obj) => { for (const [k, v] of Object.entries(obj)) s[`${prefix}:${k}`] = v; };
  tag('userdata', walk(path.join(APPDATA, 'BIOTENSOR Vision Forge'), 8, {}));
  for (const name of (() => { try { return readdirSync(LOCALAPPDATA).filter((n) => /biotensor/i.test(n)); } catch { return []; } })()) {
    tag('localdata', walk(path.join(LOCALAPPDATA, name), 6, {}));
  }
  tag('projects', walk(path.join(HOME, 'Documents', 'BIOTENSOR Projects'), 2, {}));
  // Claude configuration (agent + guard + settings)
  tag('claude', walk(path.join(MAIN_REPO, '.claude'), 4, {}, (p) => /\.lock$/i.test(p)));
  for (const f of [path.join(HOME, '.claude', 'settings.json'), path.join(HOME, '.claude', 'settings.local.json')]) {
    try { const x = statSync(f); s[`claude-user:${f}`] = `${x.size}:${Math.round(x.mtimeMs)}`; } catch { /* absent */ }
  }
  // shared Python environments (installs add or remove top-level packages) and the development node_modules
  for (const v of ['03-VISION-FORGE/host/.venv', '03-VISION-FORGE/engine/.venv', '04-VISION-RUNTIME/runtime/.venv']) {
    const sp = path.join(MAIN_REPO, v, 'Lib', 'site-packages');
    try { s[`venv:${v}`] = readdirSync(sp).sort().join('|'); } catch { /* absent */ }
    try { const x = statSync(path.join(MAIN_REPO, v, 'pyvenv.cfg')); s[`venv-cfg:${v}`] = `${x.size}:${Math.round(x.mtimeMs)}`; } catch { /* absent */ }
  }
  for (const nm of ['03-VISION-FORGE/desktop/node_modules', '04-VISION-RUNTIME/player/node_modules']) {
    const d = path.join(MAIN_REPO, nm);
    try { s[`node_modules:${nm}`] = readdirSync(d).sort().join('|'); } catch { /* absent */ }
    try { const x = statSync(path.join(d, '.package-lock.json')); s[`node_modules-lock:${nm}`] = `${x.size}:${Math.round(x.mtimeMs)}`; } catch { /* absent */ }
    tag(`node_modules-cache:${nm}`, walk(path.join(d, '.vite'), 6, {}));
  }
  return s;
}

const snapFile = (input) => path.join(SNAP_DIR, `snapshot-${String(input.agent_id || input.session_id || 'unknown').replace(/[^\w-]/g, '_')}.json`);

function ensureSnapshot(input) {
  const f = snapFile(input);
  if (existsSync(f)) {
    try { preexistingRunFolders = JSON.parse(readFileSync(f, 'utf8')).qaRunFoldersAtStart ?? null; } catch { preexistingRunFolders = null; }
    return;
  }
  mkdirSync(SNAP_DIR, { recursive: true });
  preexistingRunFolders = listRunFolders();
  writeFileSync(f, JSON.stringify({
    taken: new Date().toISOString(), qaRunFoldersAtStart: preexistingRunFolders, snapshot: takeSnapshot(),
  }), 'utf8');
  log(`SNAPSHOT taken for ${input.agent_id || input.session_id}`);
}

function compareSnapshot(input) {
  const f = snapFile(input);
  if (!existsSync(f)) { log('STOP no snapshot (the subagent made no guarded call)'); return []; }
  const before = JSON.parse(readFileSync(f, 'utf8')).snapshot;
  const after = takeSnapshot();
  const changed = [];
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[k] !== after[k]) changed.push(`${k} (${before[k] === undefined ? 'added' : after[k] === undefined ? 'removed' : 'changed'})`);
  }
  writeFileSync(f.replace(/\.json$/, '.diff.json'), JSON.stringify({ compared: new Date().toISOString(), changed }, null, 2), 'utf8');
  return changed;
}

// ------------------------------------------------------------------ stop audit

/** Links found inside the QA-* run folders made in this session (scripts can create them where the pre-check cannot see). */
function linksInNewRunFolders(input) {
  let start = null;
  try { start = JSON.parse(readFileSync(snapFile(input), 'utf8')).qaRunFoldersAtStart ?? null; } catch { /* none */ }
  if (!start) return [];
  const found = [];
  const scan = (dir, depth) => {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) { found.push(p); continue; } // junctions are reported as links too; never followed
      if (st.isDirectory() && depth > 1) scan(p, depth - 1);
    }
  };
  for (const name of listRunFolders().filter((n) => !start.includes(n))) {
    const dir = path.join(QA_RUNS_BUG02, name);
    try { if (lstatSync(dir).isSymbolicLink()) { found.push(dir); continue; } } catch { continue; }
    scan(dir, 12);
  }
  return found;
}

function stopAudit(input) {
  const problems = [];
  const links = linksInNewRunFolders(input);
  if (links.length) problems.push(`links (junction/symlink) inside QA run folders: ${links.slice(0, 10).join(', ')}`);
  const out = git(['-C', QA_WORKTREE, 'status', '--porcelain=v1', '--untracked-files=all']);
  if (out.startsWith('ERR')) log(`STOP git status failed: ${out}`);
  const bad = out.startsWith('ERR') ? [] : out.split('\n').filter(Boolean)
    .map((l) => l.slice(3).replace(/^"|"$/g, '').split(' -> ').pop()).filter((rel) => !isTestPath(norm(rel)));
  if (bad.length) problems.push(`production files changed in the QA worktree: ${bad.slice(0, 20).join(', ')}`);
  const changed = compareSnapshot(input);
  if (changed.length) problems.push(`protected places changed during this QA run: ${changed.slice(0, 20).join(', ')}`
    + `${changed.length > 20 ? ` (+${changed.length - 20} more)` : ''}`);
  if (problems.length === 0) { log('STOP clean'); return; }
  log(`STOP ${problems.join(' | ')}`);
  if (input.stop_hook_active) return; // already told once; let it finish
  process.stderr.write(`biotensor-qa guard: ${problems.join('; ')}. Do NOT try to revert anything. Put "GUARD VIOLATION" `
    + 'with this list at the top of your report, and mark affected results as BLOCKED until the main agent checks it. '
    + `Details: ${SNAP_DIR}\n`);
  process.exit(2);
}

// ------------------------------------------------------------------ main

const mode = process.argv[2];
let input;
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {
  if (mode === 'pre') deny('could not read the tool call (failing closed).');
  process.exit(0);
}
if (mode === 'pre' && !ROOT_OK) deny(`the Workspace root ${MAIN_REPO} is not the BIOTENSOR repository (no .git / AGENTS.md): failing closed.`);
try {
  if (mode === 'stop') {
    stopAudit(input);
  } else {
    const tool = input.tool_name || '';
    const ti = input.tool_input || {};
    ensureSnapshot(input);
    if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) checkFile(ti);
    else if (/^(Bash|PowerShell)$/.test(tool)) checkShell(String(ti.command || ''));
  }
} catch (e) {
  if (mode === 'pre') deny(`guard error, failing closed: ${e.message}`);
}
process.exit(0);
