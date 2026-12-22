#!/usr/bin/env node
// Guard for the biotensor-qa subagent. Wired in .claude/agents/biotensor-qa.md as frontmatter hooks (matcher "*"),
// so it sees every tool call of that subagent and nothing else.
//   node biotensor-qa-guard.mjs pre   -> PreToolUse  (exit 2 + stderr = the call is refused)
//   node biotensor-qa-guard.mjs stop  -> Stop / SubagentStop (audit: protected places, earlier evidence, links)
//
// POLICY: FAIL CLOSED (allowlist). Unknown tools, unknown commands, unparsable commands and any write whose target
// cannot be proven to be inside the QA area are refused.
//  - File tools (Write/Edit/...): the canonical path (.. resolved, junctions / symlinks / 8.3 names followed) must be
//    exactly the written path and inside the QA area (see writableReason).
//  - Bash: parsed by a strict lexer (quotes, operators, redirections). Any expansion ($, backtick), subshell, group,
//    here-doc or process substitution is refused. Every simple command must be on the allowlist below.
//  - PowerShell: parsed by PowerShell's own parser (AST). Every command, method call, assignment and redirection must
//    be on the allowlist below; non-constant arguments are refused wherever they could name a write target.
//  - Relative paths are resolved against every working directory the command could be in (the tool call's cwd and
//    each cd target before it); all of them must be allowed.
//  - Code that QA wrote itself runs only as `node --permission --allow-fs-read=* --allow-fs-write=<QA folder> ...`
//    (Node's permission model: no writes elsewhere, no child processes, no workers, no addons).
//  - Test runners for the developers' committed tests run as fixed forms (vitest --no-cache, node --test, pytest -B
//    -p no:cacheprovider, tsc --noEmit, eslint / prettier --check, one pinned read-only DB script).
// LIMITS (stated, not hidden): it guards against mistakes, it is not an OS sandbox.
//  - Developer test code run through the allowed runners is trusted: what it writes is only seen by the stop audit.
//  - Node's permission model follows links that already exist; QA areas cannot hold links (creating them is refused,
//    recursive copies must dereference, the stop audit scans for links), so this needs a link made outside QA.
//  - Reading is not restricted, except key / secret files.
//  - The stop audit reports after the fact; it cannot undo.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
// Owner-approved 2026-12-21: QA evidence may also go in NEW run folders named QA-* directly under qa-runs/bug02/.
const QA_RUNS_BUG02 = path.join(MAIN_REPO, 'qa-runs', 'bug02');
const DESKTOP_APP = path.join(MAIN_REPO, '03-VISION-FORGE', 'desktop');
// Scripts QA may run with Python: pinned by content hash (a changed file is refused).
const TRUSTED_PY = new Map([
  [path.join(QA_RUNS_BUG02, 'E2E-20261221', 'tools', 'db_ro.py'), '6346170157a42d7cf15700ce7c633a6b2593f1ec5501ae48cd884c82056b8926'],
]);

// ------------------------------------------------------------------ paths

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

const N = { main: norm(MAIN_REPO), qa: norm(QA_WORKTREE), ev: norm(QA_EVIDENCE), runs: norm(QA_RUNS_BUG02), desk: norm(DESKTOP_APP) };
const within = (file, dir) => file === dir || file.startsWith(`${dir}/`);

/** A path (relative to the QA worktree) that is test code: test folders and test files only. */
function isTestPath(rel) {
  if (/(^|\/)(node_modules|\.venv|dist|dist-electron|release|\.git|\.github)(\/|$)/.test(rel)) return false;
  return /(^|\/)(tests?|e2e|__tests__)\//.test(rel)
    || /\.(test|spec|e2e)\.[cm]?[jt]sx?$/.test(rel)
    || /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(rel);
}

/** Session start lists (from the snapshot file): earlier evidence that stays read-only. */
let start = null; // { runs: [...], evidence: [...] } lower-case relative names

function listRunFolders() {
  try { return readdirSync(QA_RUNS_BUG02).map((n) => n.toLowerCase()).filter((n) => n.startsWith('qa-')); } catch { return []; }
}
/** Entries of the QA evidence folder at depth 1 and 2 ("reports", "reports/x"). */
function listEvidence() {
  const out = [];
  let top = [];
  try { top = readdirSync(QA_EVIDENCE, { withFileTypes: true }); } catch { return out; }
  for (const e of top) {
    out.push(e.name.toLowerCase());
    if (e.isDirectory()) {
      try { for (const s of readdirSync(path.join(QA_EVIDENCE, e.name))) out.push(`${e.name}/${s}`.toLowerCase()); } catch { /* skip */ }
    }
  }
  return out;
}

/**
 * Why QA may write `raw` (absolute), or null when it may not. The path must exist on disk exactly as written
 * (canonical === lexical: no junction, symlink or 8.3 alias anywhere along it) and lie in:
 *  - a QA-* run folder under qa-runs/bug02 that did not exist when the session started;
 *  - the QA evidence folder, below a depth-1 or depth-2 entry that did not exist at start (earlier reports stay);
 *  - test code in the QA worktree.
 */
function writableReason(raw, dirOk = false) {
  const lex = lexical(raw);
  if (!lex || /[*?[\]{}]/.test(lex)) return null;
  if (canonical(raw) !== lex) return null;
  if (!start) return null; // fail closed without the session start lists
  if (lex.startsWith(`${N.runs}/`)) {
    const parts = lex.slice(N.runs.length + 1).split('/');
    const first = parts[0];
    if (!/^qa-[a-z0-9][a-z0-9._-]*$/.test(first) || first.endsWith('.')) return null;
    if (start.runs.includes(first)) return null;
    // The QA-* entry itself must be a folder (made now or already a folder): a plain file named QA-* directly in
    // qa-runs/bug02 is not a QA run folder (independent QA 2026-12-22, QA-01).
    if (parts.length === 1 && !dirOk) {
      try { if (!statSync(path.join(QA_RUNS_BUG02, first)).isDirectory()) return null; } catch { return null; }
    }
    return 'new QA run folder';
  }
  if (lex.startsWith(`${N.ev}/`)) {
    const parts = lex.slice(N.ev.length + 1).split('/');
    if (parts[0] === '.guard' || parts[0] === 'guard.log') return null;
    if (!start.evidence.includes(parts[0])) return 'new evidence folder';
    if (parts.length >= 2 && !start.evidence.includes(`${parts[0]}/${parts[1]}`)) {
      try { if (!statSync(path.join(QA_EVIDENCE, parts[0])).isDirectory()) return null; } catch { return null; }
      return 'new evidence entry';
    }
    return null;
  }
  if (lex.startsWith(`${N.qa}/`) && isTestPath(lex.slice(N.qa.length + 1))) return 'test code in the QA worktree';
  return null;
}
/** QA-writable places of any kind (an executable there was written or copied by QA). */
const inQaArea = (p) => { const c = canonical(p) || lexical(p); return within(c, N.runs) && /\/qa-[^/]+/.test(c.slice(N.runs.length)) || within(c, N.ev) || within(c, N.qa); };

const SECRET = /\.gpg\b|biotensor-keys|license-keys|\.pem\b|\.pfx\b|\.p12\b|\.key\b|id_rsa|id_ed25519|\.env(\.|$|\s|["'])|credentials|secrets?\.json|private[-_]?key/i;

// ------------------------------------------------------------------ outcome

function log(line) {
  try {
    mkdirSync(QA_EVIDENCE, { recursive: true });
    appendFileSync(path.join(QA_EVIDENCE, 'guard.log'), `${new Date().toISOString()} ${line}\n`, 'utf8');
  } catch { /* logging must never decide the outcome */ }
}
class Denied extends Error {}
function deny(reason) {
  throw new Denied(reason);
}
const AREA_HELP = `Allowed write targets: new folders ${path.join(QA_RUNS_BUG02, 'QA-<name>')}\\ made in this session, new `
  + `entries in ${QA_EVIDENCE}\\ (e.g. reports\\<new>\\), test code in ${QA_WORKTREE}. Earlier evidence is read-only; `
  + 'paths must be absolute or provably inside those (no junctions / links on the way).';

// ------------------------------------------------------------------ file tools

function checkFile(input) {
  const raw = input.file_path || input.notebook_path || input.path;
  if (!raw) deny('no file path given');
  if (!writableReason(raw)) deny(`writing ${raw} is not allowed for QA. ${AREA_HELP}`);
}

function checkRead(tool, input) {
  const p = String(input.file_path || input.path || input.pattern || '') + ' ' + String(input.glob || '');
  if (SECRET.test(p)) deny(`${tool}: keys and secret files are off-limits for QA.`);
}

// ------------------------------------------------------------------ shell: shared command policy

/** Working directories a command may run in: every one must allow what it does. */
function resolveAll(word, cwds) {
  if (lexical(word)) return [word];
  if (/^[a-zA-Z]:[^/\\]/.test(word)) return null; // drive-relative (C:x): refuse
  if (!cwds.length || cwds.some((c) => !c)) return null;
  return cwds.map((c) => path.win32.join(c, word));
}
function mustWrite(word, cwds, what, dirOk = false) {
  if (word === '/dev/null' || /^nul$/i.test(word)) return;
  const all = resolveAll(word, cwds);
  if (!all) deny(`${what}: "${word}" is relative and the working directory is unknown or ambiguous; use an absolute path. ${AREA_HELP}`);
  for (const p of all) if (!writableReason(p, dirOk)) deny(`${what}: "${p}" is not a QA write area. ${AREA_HELP}`);
}
/** A path QA did not write (developer code), so running it is the developers' trust, not QA's. */
function mustBeDevCode(word, cwds, what) {
  const all = resolveAll(word, cwds);
  if (!all) deny(`${what}: "${word}" must be an absolute path (or relative to a known working directory).`);
  for (const p of all) {
    const c = canonical(p);
    if (!c || !within(c, N.main) || within(c, norm(path.join(MAIN_REPO, 'qa-runs'))) || /\/node_modules\//.test(c)) {
      deny(`${what}: "${p}" is not committed developer code in the repository (QA-written code runs only under node --permission).`);
    }
  }
}
function cwdsAre(cwds, dir, what) {
  if (!cwds.length || cwds.some((c) => !c || norm(c) !== norm(dir))) deny(`${what} must run with the working directory ${dir} (cd there first, alone, or use the Bash tool cwd).`);
}
function cwdsInRepoCode(cwds, what) {
  for (const c of cwds) {
    const n = c ? canonical(c) : '';
    if (!n || !within(n, N.main) || within(n, norm(path.join(MAIN_REPO, 'qa-runs')))) deny(`${what} must run inside the repository (not qa-runs), so that it runs developer tests only.`);
  }
}

const ENV_OK = new Set(['temp', 'tmp', 'tmpdir', 'pythondontwritebytecode', 'pythonutf8', 'pythonioencoding', 'ci', 'no_color', 'force_color', 'lang', 'lc_all', 'tz']);
function checkEnvAssign(k, v, cwds) {
  const key = k.toLowerCase();
  if (!ENV_OK.has(key)) deny(`setting ${k} is not allowed for QA (allowed: ${[...ENV_OK].join(', ')}).`);
  if (['temp', 'tmp', 'tmpdir'].includes(key)) {
    if (v === null) deny(`${k} must be a constant path.`);
    mustWrite(v, cwds, `${k}`);
  }
}

const READ_ONLY = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'sha256sum', 'sha1sum', 'md5sum',
  'cmp', 'diff', 'stat', 'file', 'pwd', 'echo', 'printf', 'true', 'false', 'test', '[', 'basename', 'dirname', 'realpath',
  'readlink', 'du', 'df', 'which', 'type', 'cut', 'tr', 'nl', 'column', 'comm', 'paste', 'fold', 'rev', 'seq', 'tac', 'od',
  'hexdump', 'jq', 'whoami', 'hostname', 'uname', 'id', 'cygpath', 'sleep', 'ps', 'tasklist', 'netstat', 'where', 'date',
  'sort', 'uniq', 'find', 'xxd', 'tree']);
const GIT_READ = new Set(['status', 'log', 'show', 'diff', 'rev-parse', 'ls-files', 'ls-tree', 'cat-file', 'blame', 'branch',
  'worktree', 'for-each-ref', 'describe', 'grep', 'remote', 'config', 'shortlog', 'merge-base', 'name-rev', 'rev-list',
  'show-ref', 'check-ignore', 'diff-tree', 'diff-index', 'diff-files', 'count-objects', 'version', 'help', 'checkout', 'archive']);

/** A simple command: name (as written), args (strings; null = not a constant), and the working directories. */
function checkCommand(rawName, args, cwds) {
  if (rawName === null) deny('the command name is not a constant (variables / expressions cannot be checked).');
  const base = rawName.replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '');
  if (/[\\/]/.test(rawName)) {
    const all = resolveAll(rawName, cwds) || [];
    if (!all.length || all.some((p) => inQaArea(p))) deny(`running a program from a QA-writable place is not allowed: ${rawName}`);
  }
  const has = (...f) => args.some((a) => a !== null && f.some((x) => a === x || (x.endsWith('=') && a.startsWith(x))));
  const consts = () => { if (args.some((a) => a === null)) deny(`${base}: non-constant arguments cannot be checked.`); return args; };
  const joined = args.filter((a) => a !== null).join(' ');
  if (SECRET.test(joined)) deny('keys and secret files are off-limits for QA.');

  if (READ_ONLY.has(base)) {
    const a = args.map((x) => x ?? '');
    if (base === 'sort' && a.some((x) => /^-[a-z]*o|^--output/i.test(x))) deny('sort -o writes a file.');
    if (base === 'uniq' && a.filter((x) => !x.startsWith('-')).length > 1) deny('uniq with two files writes the second.');
    if (base === 'xxd' && a.filter((x) => !x.startsWith('-')).length > 1) deny('xxd with two files writes the second.');
    if (base === 'tree' && a.some((x) => /^-o/.test(x))) deny('tree -o writes a file.');
    if (base === 'date' && a.some((x) => /^-s|^--set/.test(x))) deny('date -s is not allowed.');
    if (base === 'find' && a.some((x) => /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(x))) deny('find may only list (no -delete / -exec / -fprint).');
    if (base === 'rg' && a.some((x) => /^--pre(=|$)/.test(x))) deny('rg --pre runs a program.');
    return;
  }
  switch (base) {
    case 'git': return checkGit(consts(), cwds);
    case 'mkdir': case 'touch': case 'rmdir': {
      const pos = consts().filter((x) => !/^-/.test(x));
      if (args.some((x) => /^-/.test(x) && !/^-(p|v|c|a|m|-parents|-verbose)$/.test(x))) deny(`${base}: unknown option.`);
      if (!pos.length) deny(`${base}: no path.`);
      for (const p of pos) mustWrite(p, cwds, base, base === 'mkdir');
      return;
    }
    case 'rm': {
      const a = consts();
      if (a.some((x) => /^-/.test(x) && !/^-[rRfv]+$|^--(recursive|force|verbose)$|^--$/.test(x))) deny('rm: unknown option.');
      const pos = a.filter((x) => !/^-/.test(x));
      if (!pos.length) deny('rm: no path.');
      for (const p of pos) mustWrite(p, cwds, 'rm');
      return;
    }
    case 'tee': {
      const a = consts();
      if (a.some((x) => /^-/.test(x) && !/^-a$|^--append$/.test(x))) deny('tee: unknown option.');
      for (const p of a.filter((x) => !/^-/.test(x))) mustWrite(p, cwds, 'tee');
      return;
    }
    case 'cp': case 'mv': {
      const a = consts();
      let target = null;
      const pos = [];
      let recursive = false;
      let deref = false;
      for (let i = 0; i < a.length; i++) {
        const x = a[i];
        if (x === '-t' || x === '--target-directory') { target = a[++i]; continue; }
        if (x.startsWith('--target-directory=')) { target = x.slice(19); continue; }
        if (/^--/.test(x)) {
          if (['--recursive'].includes(x)) recursive = true;
          else if (['--dereference'].includes(x)) deref = true;
          else if (!['--force', '--verbose', '--no-clobber', '--update', '--preserve', '--no-target-directory', '--'].includes(x) && !/^--preserve=/.test(x)) deny(`${base}: option ${x} is not allowed.`);
          continue;
        }
        if (/^-[a-zA-Z]+$/.test(x)) {
          for (const ch of x.slice(1)) {
            if (base === 'cp' && 'rR'.includes(ch)) recursive = true;
            else if (base === 'cp' && ch === 'L') deref = true;
            else if (!'fvnupT'.includes(ch)) deny(`${base}: option -${ch} is not allowed (links, archive mode and interactive copies are refused).`);
          }
          continue;
        }
        pos.push(x);
      }
      if (base === 'cp' && recursive && !deref) deny('cp -r must also have -L (copy what links point to, never the links).');
      if (!target) { if (pos.length < 2) deny(`${base}: needs a source and a target.`); target = pos.pop(); }
      mustWrite(target, cwds, `${base} target`);
      if (base === 'mv') for (const p of pos) mustWrite(p, cwds, 'mv source (it is removed)');
      return;
    }
    case 'node': return checkNode(consts(), cwds);
    case 'npx': return checkNpx(consts(), cwds);
    case 'npm': {
      const a = consts();
      if (!(a.length === 2 && a[0] === 'run' && ['typecheck', 'lint'].includes(a[1]))) {
        deny('npm: only "npm run typecheck" and "npm run lint" (use "npx vitest run --no-cache" for tests).');
      }
      return cwdsAre(cwds, DESKTOP_APP, 'npm run');
    }
    case 'python': case 'python3': case 'py': return checkPython(consts(), cwds);
    case 'curl': {
      const a = consts();
      const urls = a.filter((x) => /^https?:/i.test(x));
      if (!urls.length || urls.some((u) => !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(u))) deny('curl: only http://127.0.0.1 / localhost.');
      for (let i = 0; i < a.length; i++) {
        const x = a[i];
        if (/^https?:/i.test(x)) continue;
        if (['-m', '--max-time', '-H', '--header', '-w', '--write-out'].includes(x)) { i++; continue; }
        if (!/^-[sSfiI]+$|^--(silent|show-error|fail|include|head)$/.test(x)) deny(`curl: option ${x} is not allowed (GET to this machine only, no files).`);
      }
      return;
    }
    case 'cd': deny('cd is handled before the command check');
    default:
      deny(`"${rawName}" is not on the QA command allowlist. Allowed: read-only commands (${[...READ_ONLY].slice(0, 12).join(', ')}, ...), `
        + 'git (read-only), mkdir/touch/cp/mv/rm/tee into QA areas, npx vitest run --no-cache / tsc --noEmit / eslint / prettier --check, '
        + 'npm run typecheck|lint, node --test / --check / --permission, pytest (-B -p no:cacheprovider), a pinned DB script, curl to 127.0.0.1. '
        + 'Write files with the Write tool.');
  }
}

function checkGit(t, cwds) {
  let i = 0;
  while (i < t.length && t[i].startsWith('-')) {
    if (t[i] === '-C') i += 2;
    else if (t[i] === '--no-pager' || t[i] === '--version') i += 1;
    else deny(`git option ${t[i]} is not allowed for QA.`);
  }
  const sub = (t[i] || '').toLowerCase();
  const rest = t.slice(i + 1).map((x) => x.toLowerCase());
  if (!sub && t.includes('--version')) return;
  if (!GIT_READ.has(sub)) deny(`"git ${sub}" is not allowed for QA (read-only git only; no commit, push, merge or file changes).`);
  if (rest.some((x) => /^--output(=|$)|^-o$|^-o\S|^--open-files-in-pager|^-O/.test(x))) deny('git: writing output files / running pagers is not allowed.');
  if (sub === 'config' && !rest.some((x) => ['--get', '--get-all', '--list', '-l', '--show-origin', '--get-regexp'].includes(x))) deny('git config may only be read.');
  if (sub === 'config' && rest.some((x) => ['--add', '--unset', '--unset-all', '--replace-all', '--edit', '-e', '--rename-section', '--remove-section'].includes(x))) deny('git config may only be read.');
  if (sub === 'branch' && rest.some((x) => /^-(d|D|m|M|c|C|f|u)$|^--(delete|move|copy|force|set-upstream-to|unset-upstream|edit-description)/.test(x) || !x.startsWith('-'))) deny('git branch may only list branches.');
  if (sub === 'worktree' && rest[0] !== 'list') deny('git worktree: QA may only list worktrees.');
  if (sub === 'remote' && rest.some((x) => !['-v', '--verbose', 'show', 'get-url'].includes(x) && !/^[\w.-]+$/.test(x) || ['add', 'remove', 'rm', 'rename', 'set-url', 'prune', 'update', 'set-head', 'set-branches'].includes(x))) deny('git remote may only be listed.');
  if (sub === 'checkout') {
    const ci = t.indexOf('-C');
    const target = ci >= 0 && ci < i ? norm(t[ci + 1]) : (cwds.length === 1 && cwds[0] ? norm(cwds[0]) : '');
    if (!target || !within(target, N.qa)) deny('git checkout is allowed only in the QA worktree (git -C <QA worktree> checkout --detach <commit>).');
    if (!rest.includes('--detach') || rest.some((x) => ['-b', '-B', '-f', '--force', '--', '.', '-p', '--patch', '--orphan', '-m', '--merge'].includes(x))) deny('git checkout: only "checkout --detach <commit>" in the QA worktree.');
  }
}

function checkNode(a, cwds) {
  if (a.length === 1 && ['--version', '-v'].includes(a[0])) return;
  if (a[0] === '--check') {
    if (a.length !== 2) deny('node --check takes one file.');
    return;
  }
  if (a[0] === '--test') {
    const files = [];
    for (const x of a.slice(1)) {
      if (/^--test-(reporter|name-pattern|skip-pattern|only|concurrency|timeout)(=|$)/.test(x)) continue;
      if (/^--test-reporter-destination=/.test(x)) { mustWrite(x.split('=').slice(1).join('='), cwds, 'node --test reporter destination'); continue; }
      if (x.startsWith('-')) deny(`node --test: option ${x} is not allowed.`);
      files.push(x);
    }
    if (!files.length) deny('node --test needs explicit test files (it would otherwise discover and run any test file).');
    for (const f of files) mustBeDevCode(f, cwds, 'node --test');
    return;
  }
  if (a[0] === '--permission') {
    let i = 1;
    let read = false;
    let write = 0;
    for (; i < a.length && a[i].startsWith('-'); i++) {
      const x = a[i];
      if (x === '--allow-fs-read=*') { read = true; continue; }
      if (x.startsWith('--allow-fs-write=')) {
        const dir = x.slice(17).replace(/^["']|["']$/g, '');
        if (!dir || dir.includes('*')) deny('node --permission: --allow-fs-write must be one QA folder (no *).');
        mustWrite(dir, cwds, 'node --allow-fs-write');
        write++;
        continue;
      }
      if (x === '--no-warnings') continue;
      if (x === '-e' || x === '--eval') { i++; if (i >= a.length) deny('node -e needs code.'); return finishPermission(read, write); }
      deny(`node --permission: option ${x} is not allowed (no child processes, workers, addons, preloads or extra grants).`);
    }
    if (i >= a.length) deny('node --permission: no script.');
    return finishPermission(read, write);
  }
  deny('node: only --version, --check <file>, --test <committed test files>, or --permission --allow-fs-read=* --allow-fs-write=<QA folder> <script>.');
}
function finishPermission(read, write) {
  if (!read || !write) deny('node --permission needs --allow-fs-read=* and at least one --allow-fs-write=<QA folder>.');
}

function checkNpx(a, cwds) {
  const tool = a[0];
  const rest = a.slice(1);
  if (tool === 'vitest') {
    if (rest[0] !== 'run' || !rest.includes('--no-cache')) deny('vitest: only "npx vitest run --no-cache ..." (the cache would be written into node_modules).');
    for (let i = 1; i < rest.length; i++) {
      const x = rest[i];
      if (!x.startsWith('-')) continue; // test file filters (matched against the project's own include list)
      if (['--no-cache', '--silent', '--passWithNoTests', '--bail'].includes(x) || /^--(reporter|maxWorkers|minWorkers|bail|testTimeout)=/.test(x)) continue;
      if (['-t', '--testNamePattern', '--reporter'].includes(x)) { i++; continue; }
      if (/^--testNamePattern=/.test(x)) continue;
      if (/^--outputFile(\.\w+)?=/.test(x)) { mustWrite(x.split('=').slice(1).join('='), cwds, 'vitest --outputFile'); continue; }
      deny(`vitest option ${x} is not allowed for QA (no update / watch / coverage / config / root changes).`);
    }
    return cwdsAre(cwds, DESKTOP_APP, 'npx vitest');
  }
  if (tool === 'tsc') {
    if (!rest.includes('--noEmit')) deny('tsc: only with --noEmit.');
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '-p' || rest[i] === '--project') { i++; continue; }
      if (rest[i] !== '--noEmit' && rest[i] !== '--pretty') deny(`tsc option ${rest[i]} is not allowed for QA.`);
    }
    return cwdsAre(cwds, DESKTOP_APP, 'npx tsc');
  }
  if (tool === 'eslint') {
    for (const x of rest) if (x.startsWith('-') && !['--max-warnings', '--format', '-f', '--no-color', '--quiet'].includes(x) && !/^--(max-warnings|format)=/.test(x) && !/^\d+$/.test(x)) deny(`eslint option ${x} is not allowed (no --fix / --cache / config / plugins).`);
    return cwdsAre(cwds, DESKTOP_APP, 'npx eslint');
  }
  if (tool === 'prettier') {
    if (!rest.some((x) => ['--check', '-c', '--list-different', '-l'].includes(x))) deny('prettier: only --check / --list-different.');
    for (const x of rest) if (x.startsWith('-') && !['--check', '-c', '--list-different', '-l', '--no-color', '--log-level=warn'].includes(x)) deny(`prettier option ${x} is not allowed (no --write / --cache / config / plugins).`);
    return cwdsAre(cwds, DESKTOP_APP, 'npx prettier');
  }
  deny('npx: only vitest run --no-cache, tsc --noEmit, eslint, prettier --check (no downloads, no other tools).');
}

function checkPython(a, cwds) {
  if (a.length === 1 && ['--version', '-V'].includes(a[0])) return;
  let i = 0;
  const flags = new Set();
  for (; i < a.length && /^-[IBsEuS]+$/.test(a[i]); i++) for (const ch of a[i].slice(1)) flags.add(ch);
  if (!flags.has('B')) deny('python: add -B (no bytecode written into the shared environments).');
  if (a[i] === '-m' && a[i + 1] === 'pytest') {
    const rest = a.slice(i + 2);
    if (!(rest.includes('-p') && rest[rest.indexOf('-p') + 1] === 'no:cacheprovider')) deny('pytest: add -p no:cacheprovider (no .pytest_cache written into the repository).');
    const paths = [];
    for (let j = 0; j < rest.length; j++) {
      const x = rest[j];
      if (x === '-p') { if (rest[j + 1] !== 'no:cacheprovider') deny('pytest: no other plugins.'); j++; continue; }
      if (['-q', '-v', '-vv', '-x', '-s', '-rA', '-ra', '--no-header', '--tb=short', '--tb=line', '--tb=no', '--color=no', '-W', '-k', '-m'].includes(x)) { if (['-k', '-m', '-W'].includes(x)) j++; continue; }
      if (/^--(junitxml|junit-xml)=/.test(x)) { mustWrite(x.split('=').slice(1).join('='), cwds, 'pytest --junitxml'); continue; }
      if (/^-k\S|^--maxfail=\d+$|^--durations=\d+$/.test(x)) continue;
      if (x.startsWith('-')) deny(`pytest option ${x} is not allowed for QA (no --basetemp / -c / --rootdir / plugins).`);
      paths.push(x.split('::')[0]);
    }
    for (const p of paths) mustBeDevCode(p, cwds, 'pytest');
    if (!paths.length) cwdsInRepoCode(cwds, 'pytest without paths');
    return;
  }
  const script = a[i];
  if (!script || script.startsWith('-')) deny('python: only -m pytest ... or a pinned read-only script (inline code is refused).');
  if (!flags.has('I')) deny('python: run scripts with -I (isolated: no current-folder imports).');
  const all = resolveAll(script, cwds);
  if (!all) deny('python: give the script as an absolute path.');
  for (const p of all) {
    const pin = [...TRUSTED_PY].find(([k]) => norm(k) === canonical(p));
    if (!pin) deny(`python: ${p} is not a pinned QA script (allowed: ${[...TRUSTED_PY.keys()].join(', ')}). Use node --permission for your own scripts.`);
    const sha = createHash('sha256').update(readFileSync(p)).digest('hex');
    if (sha !== pin[1]) deny(`python: ${p} changed since it was pinned (sha256 ${sha}).`);
  }
}

// ------------------------------------------------------------------ Bash: strict lexer

/**
 * Splits a Bash command into simple commands. Refuses ($, backtick, (, ), <<, <(, >(, !) anything it cannot
 * evaluate statically. Returns [{ sep, assigns:[[k,v]], words:[string], redirs:[{op, target}] }].
 */
function lexBash(cmd) {
  const cmds = [];
  let cur = { sep: null, assigns: [], words: [], globs: [], redirs: [] };
  let word = null; // string being built, null = none
  let glob = false; // the word has an unquoted * ? [ ] { } (the shell may expand it)
  let pendingRedir = null;
  let i = 0;
  const bad = (what) => deny(`Bash: ${what} cannot be checked statically, so it is refused (fail closed). Use plain words and absolute paths.`);
  const endWord = () => {
    if (word === null) return;
    if (pendingRedir) { if (glob) bad('a redirection target with wildcards'); cur.redirs.push({ op: pendingRedir, target: word }); pendingRedir = null; }
    else if (!cur.words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) { if (glob) bad('a variable value with wildcards'); cur.assigns.push([word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)]); }
    else { cur.words.push(word); cur.globs.push(glob); }
    word = null;
    glob = false;
  };
  const endCmd = (sep) => {
    endWord();
    if (pendingRedir) bad('a redirection without a target');
    if (cur.words.length || cur.assigns.length || cur.redirs.length) cmds.push(cur);
    else if (sep && sep !== ';' && sep !== '\n') bad(`an empty command before "${sep}"`);
    cur = { sep, assigns: [], words: [], globs: [], redirs: [] };
  };
  while (i < cmd.length) {
    const c = cmd[i];
    if (c === '\'') {
      const j = cmd.indexOf('\'', i + 1);
      if (j < 0) bad('an unterminated quote');
      word = (word ?? '') + cmd.slice(i + 1, j);
      i = j + 1;
      continue;
    }
    if (c === '"') {
      let s = '';
      i++;
      for (;;) {
        if (i >= cmd.length) bad('an unterminated quote');
        const d = cmd[i];
        if (d === '"') { i++; break; }
        if (d === '$' || d === '`') bad('an expansion ($ or `) inside quotes');
        if (d === '\\' && i + 1 < cmd.length && '$`"\\\n'.includes(cmd[i + 1])) { s += cmd[i + 1]; i += 2; continue; }
        s += d;
        i++;
      }
      word = (word ?? '') + s;
      continue;
    }
    if (c === '\\') {
      if (cmd[i + 1] === '\n') { i += 2; continue; }
      word = (word ?? '') + (cmd[i + 1] ?? '');
      i += 2;
      continue;
    }
    if (c === '$' || c === '`') bad('an expansion ($ or `)');
    if (c === '(' || c === ')') bad('a subshell or grouping ( )');
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; continue; }
    if (c === '#' && word === null) { while (i < cmd.length && cmd[i] !== '\n') i++; continue; }
    if (c === '\n') { endCmd('\n'); i++; continue; }
    if (c === ';') { if (cmd[i + 1] === ';') bad(';;'); endCmd(';'); i++; continue; }
    if (c === '|') {
      if (cmd[i + 1] === '|') { endCmd('||'); i += 2; continue; }
      if (cmd[i + 1] === '&') bad('|&');
      endCmd('|'); i++; continue;
    }
    if (c === '&') {
      if (cmd[i + 1] === '&') { endCmd('&&'); i += 2; continue; }
      if (cmd[i + 1] === '>') { endWord(); i += 2; let op = '&>'; if (cmd[i] === '>') { op = '&>>'; i++; } pendingRedir = op; continue; }
      endCmd('&'); i++; continue;
    }
    if (c === '<' || c === '>') {
      let fd = '';
      if (word !== null && /^\d+$/.test(word) && i > 0 && cmd[i - 1] === word.at(-1)) { fd = word; word = null; } else endWord();
      if (c === '<') {
        if (cmd[i + 1] === '<' || cmd[i + 1] === '(' || cmd[i + 1] === '>') bad('a here-document, process substitution or <>');
        if (cmd[i + 1] === '&') { i += 2; while (/[\d-]/.test(cmd[i] || '')) i++; continue; }
        pendingRedir = `${fd}<`; i++; continue;
      }
      if (cmd[i + 1] === '(') bad('a process substitution');
      let op = `${fd}>`;
      i++;
      if (cmd[i] === '>') { op += '>'; i++; }
      if (cmd[i] === '|') i++;
      if (cmd[i] === '&') { i++; while (/[\d-]/.test(cmd[i] || '')) i++; continue; } // dup to another fd: no file
      pendingRedir = op;
      continue;
    }
    if (c === '!' && word === null) bad('"!"');
    if (c === '~' && word === null) bad('"~" (home expansion); use an absolute path');
    if (c === '{' && word === null && (cmd[i + 1] === ' ' || cmd[i + 1] === '\n')) bad('a { } group');
    if ('*?[]{}'.includes(c)) glob = true;
    word = (word ?? '') + c;
    i++;
  }
  endCmd(null);
  return cmds;
}

function checkBash(cmd, cwd) {
  if (SECRET.test(cmd)) deny('keys and secret files are off-limits for QA.');
  const cmds = lexBash(cmd);
  // possible = every directory a command could run in; cwds = where THIS command runs. After "cd T &&" the next
  // commands linked by && (or in their pipelines) surely run in T; ";", newline, "||" or "&" bring back all.
  let possible = [cwd || null];
  let cwds = possible;
  for (let n = 0; n < cmds.length; n++) {
    const c = cmds[n];
    if (!['&&', '|'].includes(c.sep)) cwds = possible;
    for (const r of c.redirs) {
      if (r.op.endsWith('<')) { if (SECRET.test(r.target)) deny('keys and secret files are off-limits for QA.'); continue; }
        mustWrite(r.target, cwds, 'redirection');
    }
    for (const [k, v] of c.assigns) checkEnvAssign(k, v, cwds);
    if (!c.words.length) { if (c.assigns.length) deny('setting variables for later commands is not allowed (prefix them to one command).'); continue; }
    const [name, ...args] = c.words;
    if (['cd', 'pushd', 'popd'].includes(name.toLowerCase())) {
      if (name !== 'cd' || args.length !== 1 || args[0] === '-' || c.globs[1]) deny('cd: only "cd <folder>".');
      const next = cmds[n + 1]?.sep;
      if (c.sep === '|' || next === '|') deny('cd inside a pipeline has no effect and is refused.');
      const all = resolveAll(args[0], cwds);
      if (!all) deny('cd: give an absolute folder.');
      // the old directories stay possible (the cd may fail and a later command still runs)
      possible = [...new Set([...possible, ...all])];
      cwds = c.sep !== '||' && next === '&&' ? all : possible;
      continue;
    }
    const rd = READ_ONLY.has(name.replace(/\.exe$/i, '').toLowerCase()) || name === 'git';
    c.words.forEach((w, k) => { if (c.globs[k] && !rd) deny(`"${w}": unquoted wildcards are allowed only for read-only commands (quote a literal *).`); });
    checkCommand(name, args, cwds);
  }
}

// ------------------------------------------------------------------ PowerShell: real parser (AST)

const PS_PARSER = String.raw`
$ErrorActionPreference = 'Stop'
$src = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:BT_QA_PS_SOURCE))
$tokens = $null; $errs = $null
$ast = [System.Management.Automation.Language.Parser]::ParseInput($src, [ref]$tokens, [ref]$errs)
$L = 'System.Management.Automation.Language.'
function V($e) {
  if ($e -is [System.Management.Automation.Language.StringConstantExpressionAst]) { return $e.Value }
  if ($e -is [System.Management.Automation.Language.ExpandableStringExpressionAst] -and $e.NestedExpressions.Count -eq 0) { return $e.Value }
  if ($e -is [System.Management.Automation.Language.ConstantExpressionAst]) { return [string]$e.Value }
  return $null
}
$o = [ordered]@{ errors = @($errs | ForEach-Object { $_.Message }); commands = @(); members = @(); assigns = @(); redirs = @(); splat = $false; other = @() }
foreach ($n in $ast.FindAll({ $true }, $true)) {
  $t = $n.GetType().Name
  if ($t -eq 'CommandAst') {
    $els = @()
    for ($i = 1; $i -lt $n.CommandElements.Count; $i++) {
      $e = $n.CommandElements[$i]
      if ($e -is [System.Management.Automation.Language.CommandParameterAst]) {
        $a = $null; $ac = $true
        if ($e.Argument) { $a = V $e.Argument; if ($null -eq $a) { $ac = $false } }
        $els += [ordered]@{ p = $e.ParameterName; text = $e.Extent.Text; arg = $a; argConst = $ac; hasArg = [bool]$e.Argument }
      } else {
        $els += [ordered]@{ v = (V $e); text = $e.Extent.Text; kind = $e.GetType().Name }
      }
    }
    $o.commands += [ordered]@{ name = (V $n.CommandElements[0]); op = $n.InvocationOperator.ToString(); els = $els; start = $n.Extent.StartOffset }
  } elseif ($t -eq 'InvokeMemberExpressionAst') {
    $ty = $null; if ($n.Expression -is [System.Management.Automation.Language.TypeExpressionAst]) { $ty = $n.Expression.TypeName.FullName }
    $o.members += [ordered]@{ static = $n.Static; type = $ty; member = (V $n.Member) }
  } elseif ($t -eq 'AssignmentStatementAst') {
    $left = $n.Left; if ($left -is [System.Management.Automation.Language.ConvertExpressionAst]) { $left = $left.Child }
    $name = $null; if ($left -is [System.Management.Automation.Language.VariableExpressionAst]) { $name = $left.VariablePath.UserPath }
    $o.assigns += [ordered]@{ name = $name; value = (V $n.Right.Expression); op = $n.Operator.ToString(); start = $n.Extent.StartOffset }
  } elseif ($t -eq 'FileRedirectionAst') {
    $loc = V $n.Location
    if ($null -eq $loc -and $n.Location -is [System.Management.Automation.Language.VariableExpressionAst] -and $n.Location.VariablePath.UserPath -eq 'null') { $loc = '$null' }
    $o.redirs += [ordered]@{ target = $loc; start = $n.Extent.StartOffset }
  } elseif ($t -eq 'VariableExpressionAst') {
    if ($n.Splatted) { $o.splat = $true }
  } elseif ($t -in @('FunctionDefinitionAst', 'TypeDefinitionAst', 'UsingStatementAst', 'DataStatementAst', 'ConfigurationDefinitionAst', 'DynamicKeywordStatementAst', 'TrapStatementAst')) {
    $o.other += $t
  }
}
$o | ConvertTo-Json -Depth 8 -Compress
`;

function parsePowerShell(cmd) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(PS_PARSER, 'utf16le').toString('base64')], {
    env: { ...process.env, BT_QA_PS_SOURCE: Buffer.from(cmd, 'utf8').toString('base64') },
    encoding: 'utf8',
    timeout: 20_000,
    windowsHide: true,
  });
  if (r.status !== 0 || !r.stdout.trim()) deny(`PowerShell: the command could not be parsed for checking (failing closed). ${String(r.stderr || '').slice(0, 200)}`);
  const j = JSON.parse(r.stdout.trim());
  const arr = (x) => (x === null || x === undefined ? [] : Array.isArray(x) ? x : [x]);
  return { errors: arr(j.errors), commands: arr(j.commands).map((c) => ({ ...c, els: arr(c.els) })), members: arr(j.members), assigns: arr(j.assigns), redirs: arr(j.redirs), splat: !!j.splat, other: arr(j.other) };
}

const PS_READ = new Set(['get-content', 'gc', 'cat', 'type', 'get-childitem', 'gci', 'ls', 'dir', 'get-item', 'gi', 'get-itemproperty',
  'gp', 'test-path', 'resolve-path', 'rvpa', 'select-string', 'sls', 'select-object', 'select', 'where-object', 'where', '?',
  'foreach-object', 'foreach', '%', 'sort-object', 'sort', 'measure-object', 'measure', 'group-object', 'group', 'format-table',
  'ft', 'format-list', 'fl', 'format-wide', 'fw', 'out-string', 'out-null', 'out-host', 'write-output', 'echo', 'write',
  'write-host', 'convertto-json', 'convertfrom-json', 'convertto-csv', 'convertfrom-csv', 'get-filehash', 'get-process', 'gps',
  'ps', 'get-ciminstance', 'gcim', 'get-nettcpconnection', 'get-date', 'get-location', 'gl', 'pwd', 'join-path', 'split-path',
  'compare-object', 'get-command', 'gcm', 'get-member', 'gm', 'get-psdrive', 'gdr', 'get-unique', 'start-sleep', 'sleep',
  'measure-command', 'get-acl', 'get-random', 'select-xml', 'test-json', 'get-culture', 'write-verbose', 'write-warning']);
// write cmdlets: [ordered positional params, { param: 'write' | 'read' | 'flag' | 'value' | 'type' }]
const PS_WRITE = {
  'out-file': [['filepath'], { filepath: 'write', literalpath: 'write', path: 'write', lp: 'write', pspath: 'write', encoding: 'value', append: 'flag', force: 'flag', noclobber: 'flag', width: 'value', nonewline: 'flag', inputobject: 'value' }],
  'set-content': [['path', 'value'], { path: 'write', literalpath: 'write', lp: 'write', pspath: 'write', value: 'value', encoding: 'value', force: 'flag', nonewline: 'flag', passthru: 'flag' }],
  'add-content': [['path', 'value'], { path: 'write', literalpath: 'write', lp: 'write', pspath: 'write', value: 'value', encoding: 'value', force: 'flag', nonewline: 'flag', passthru: 'flag' }],
  'new-item': [['path'], { path: 'write', itemtype: 'type', type: 'type', value: 'value', force: 'flag' }],
  'copy-item': [['path', 'destination'], { path: 'read', literalpath: 'read', lp: 'read', pspath: 'read', destination: 'write', force: 'flag', passthru: 'flag' }],
  'move-item': [['path', 'destination'], { path: 'write', literalpath: 'write', lp: 'write', pspath: 'write', destination: 'write', force: 'flag', passthru: 'flag' }],
  'remove-item': [['path'], { path: 'write', literalpath: 'write', lp: 'write', pspath: 'write', recurse: 'flag', force: 'flag' }],
  'tee-object': [['filepath'], { filepath: 'write', literalpath: 'write', append: 'flag', inputobject: 'value', encoding: 'value' }],
};
const PS_ALIAS = { cp: 'copy-item', copy: 'copy-item', cpi: 'copy-item', mv: 'move-item', move: 'move-item', mi: 'move-item',
  rm: 'remove-item', del: 'remove-item', erase: 'remove-item', ri: 'remove-item', rd: 'remove-item', rmdir: 'remove-item',
  ni: 'new-item', sc: 'set-content', ac: 'add-content', tee: 'tee-object', md: 'mkdir', mkdir: 'mkdir', cd: 'set-location',
  chdir: 'set-location', sl: 'set-location', 'set-location': 'set-location', pushd: 'push-location', 'push-location': 'push-location', popd: 'pop-location', 'pop-location': 'pop-location' };
const PS_STATIC = { math: '*', 'io.path': ['combine', 'getfilename', 'getdirectoryname', 'getfullpath', 'getextension', 'getfilenamewithoutextension'],
  'io.file': ['exists', 'readalltext', 'readalllines', 'readallbytes'], 'io.directory': ['exists', 'getfiles', 'getdirectories', 'enumeratefiles', 'enumeratedirectories'],
  convert: ['tobase64string', 'frombase64string', 'toint32', 'toint64', 'todouble', 'tostring'], string: ['join', 'format', 'isnullorempty', 'isnullorwhitespace', 'concat'],
  datetime: ['parse', 'now'], datetimeoffset: ['fromunixtimemilliseconds', 'parse'], guid: ['newguid'], regex: ['match', 'matches', 'ismatch', 'escape', 'split'],
  bitconverter: ['tostring'], 'text.encoding': ['getencoding'], 'runtime.interopservices.marshal': ['getlastwin32error'] };
const PS_INSTANCE = new Set(['split', 'substring', 'trim', 'trimstart', 'trimend', 'tolower', 'toupper', 'tolowerinvariant', 'toupperinvariant',
  'startswith', 'endswith', 'contains', 'indexof', 'lastindexof', 'padleft', 'padright', 'tostring', 'equals', 'compareto', 'gettype',
  'getstring', 'getbytes', 'tounixtimemilliseconds', 'where', 'foreach', 'tochararray', 'gethashcode']);

function paramOf(spec, p) {
  const k = p.toLowerCase();
  if (spec[k]) return k;
  const hits = Object.keys(spec).filter((x) => x.startsWith(k));
  return hits.length === 1 ? hits[0] : null;
}

function checkPowerShell(cmd, cwd) {
  if (SECRET.test(cmd)) deny('keys and secret files are off-limits for QA.');
  const ps = parsePowerShell(cmd);
  if (ps.errors.length) deny(`PowerShell: the command does not parse (${ps.errors[0]}).`);
  if (ps.splat) deny('PowerShell: splatting (@args) cannot be checked.');
  if (ps.other.length) deny(`PowerShell: ${ps.other[0]} (functions, classes, using, traps) is not allowed for QA.`);
  for (const m of ps.members) {
    const member = String(m.member ?? '').toLowerCase();
    if (!member) deny('PowerShell: a method name that is not a constant cannot be checked.');
    if (m.static) {
      const ty = String(m.type ?? '').toLowerCase().replace(/^system\./, '');
      const ok = PS_STATIC[ty];
      if (!ok || (ok !== '*' && !ok.includes(member))) deny(`PowerShell: [${m.type}]::${m.member}() is not on the read-only method list.`);
    } else if (!PS_INSTANCE.has(member)) {
      deny(`PowerShell: the method .${m.member}() is not on the read-only method list (use cmdlets; files are written only by the checked cmdlets).`);
    }
  }
  // the order of cd and the rest: possible working directories grow with each Set-Location (it may fail and go on)
  const events = [
    ...ps.commands.map((c) => ({ at: c.start, kind: 'cmd', c })),
    ...ps.assigns.map((a) => ({ at: a.start, kind: 'assign', a })),
    ...ps.redirs.map((r) => ({ at: r.start, kind: 'redir', r })),
  ].sort((x, y) => x.at - y.at);
  let cwds = [cwd || null];
  for (const ev of events) {
    if (ev.kind === 'redir') {
      if (ev.r.target === '$null') continue;
      if (ev.r.target === null) deny('PowerShell: a redirection to a non-constant target cannot be checked.');
      mustWrite(ev.r.target, cwds, 'redirection');
      continue;
    }
    if (ev.kind === 'assign') {
      const name = ev.a.name;
      if (!name) deny('PowerShell: assignments to properties or items are not allowed (only plain $variables).');
      if (/^env:/i.test(name)) { checkEnvAssign(name.slice(4), ev.a.value, cwds); continue; }
      if (/:/.test(name)) deny(`PowerShell: assigning $${name} (scope or drive variable) is not allowed.`);
      continue;
    }
    const c = ev.c;
    if (c.op === 'Dot') deny('PowerShell: dot-sourcing is not allowed.');
    if (c.name === null) deny('PowerShell: a command whose name is not a constant cannot be checked.');
    const lname = c.name.toLowerCase();
    const canon = PS_ALIAS[lname] || lname;
    if (canon === 'set-location' || canon === 'push-location') {
      const target = c.els.find((e) => e.p === undefined)?.v ?? c.els.find((e) => /^(path|literalpath)$/i.test(e.p ?? '') && e.hasArg)?.arg;
      if (!target || c.els.length !== 1) deny('Set-Location: only "cd <folder>" with one constant folder.');
      const all = resolveAll(target, cwds);
      if (!all) deny('Set-Location: give an absolute folder.');
      cwds = [...new Set([...cwds, ...all])];
      continue;
    }
    if (canon === 'pop-location') deny('Pop-Location is not allowed (the folder cannot be tracked).');
    if (PS_READ.has(canon)) {
      for (const e of c.els) {
        if (e.p !== undefined && /^(cred|comp|cims|sess)/i.test(e.p)) deny(`PowerShell: -${e.p} is not allowed for QA (no remote sessions or credentials).`);
      }
      continue;
    }
    if (canon === 'mkdir') { checkPsWrite('new-item', [{ p: 'ItemType', hasArg: true, arg: 'Directory', argConst: true }, ...c.els], cwds); continue; }
    if (PS_WRITE[canon]) { checkPsWrite(canon, c.els, cwds); continue; }
    // external programs: same rules as in Bash (git, node, npx, npm, python, ...)
    const args = c.els.map((e) => (e.p !== undefined ? (e.hasArg ? (e.argConst ? `${e.text}` : null) : e.text) : e.v));
    checkCommand(c.name, args, cwds);
  }
}

function checkPsWrite(cmdlet, els, cwds) {
  const [positional, spec] = PS_WRITE[cmdlet];
  const bound = {};
  let pos = 0;
  for (let i = 0; i < els.length; i++) {
    const e = els[i];
    if (e.p !== undefined) {
      const k = paramOf(spec, e.p);
      if (!k) deny(`${cmdlet}: parameter -${e.p} is not allowed for QA (Stream, Credential, Filter on writes, ...).`);
      if (spec[k] === 'flag') { bound[k] = true; continue; }
      let v;
      if (e.hasArg) { if (!e.argConst) deny(`${cmdlet} -${e.p}: the value is not a constant.`); v = e.arg; }
      else { const nx = els[++i]; if (!nx || nx.p !== undefined) deny(`${cmdlet} -${e.p}: no value.`); v = nx.v; if (v === null && spec[k] !== 'value') deny(`${cmdlet} -${e.p}: the value is not a constant.`); }
      bound[k] = v;
      continue;
    }
    const k = positional[pos++];
    if (!k) deny(`${cmdlet}: too many positional arguments.`);
    if (e.v === null && spec[k] !== 'value') deny(`${cmdlet}: the ${k} is not a constant.`);
    bound[k] = e.v;
  }
  if (cmdlet === 'new-item') {
    const ty = String(bound.itemtype ?? bound.type ?? 'File').toLowerCase();
    if (!['file', 'directory'].includes(ty)) deny('New-Item: only -ItemType File or Directory (no junctions, symbolic or hard links).');
  }
  const makesDir = cmdlet === 'new-item' && String(bound.itemtype ?? bound.type ?? 'File').toLowerCase() === 'directory';
  let wrote = false;
  for (const [k, v] of Object.entries(bound)) {
    if (spec[k] !== 'write') continue;
    if (typeof v !== 'string' || /[*?[\]]/.test(v)) deny(`${cmdlet} -${k}: a constant path without wildcards is required.`);
    mustWrite(v, cwds, `${cmdlet} -${k}`, makesDir);
    wrote = true;
  }
  if (!wrote) deny(`${cmdlet}: no target path given.`);
}

// ------------------------------------------------------------------ snapshot of protected places
// Commands can run code (tests are code), and those writes are invisible to PreToolUse. So the guard records the
// protected places at the subagent's first guarded call and compares them when it stops: any change is reported.

const HOME = os.homedir();
const APPDATA = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const SNAP_DIR = path.join(QA_EVIDENCE, '.guard');

/** path -> "size:mtime" for every entry under dir, at most `depth` levels deep (dirs record their own mtime). */
function walk(dir, depth, out, skip = () => false, filesOnly = false) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (skip(p, e)) continue;
    try {
      const s = statSync(p);
      if (!(filesOnly && e.isDirectory())) out[p] = `${e.isDirectory() ? 'd' : s.size}:${Math.round(s.mtimeMs)}`;
      if (e.isDirectory() && !e.isSymbolicLink() && depth > 1) walk(p, depth - 1, out, skip, filesOnly);
    } catch { /* vanished while walking */ }
  }
  return out;
}

function git(args) {
  try { return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); } catch (e) { return `ERR ${e.message}`; }
}

function takeSnapshot() {
  const s = {};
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
  const tag = (prefix, obj) => { for (const [k, v] of Object.entries(obj)) s[`${prefix}:${k}`] = v; };
  tag('userdata', walk(path.join(APPDATA, 'BIOTENSOR Vision Forge'), 8, {}));
  for (const name of (() => { try { return readdirSync(LOCALAPPDATA).filter((n) => /biotensor/i.test(n)); } catch { return []; } })()) {
    tag('localdata', walk(path.join(LOCALAPPDATA, name), 6, {}));
  }
  tag('projects', walk(path.join(HOME, 'Documents', 'BIOTENSOR Projects'), 2, {}));
  tag('claude', walk(path.join(MAIN_REPO, '.claude'), 4, {}, (p) => /\.lock$/i.test(p)));
  for (const f of [path.join(HOME, '.claude', 'settings.json'), path.join(HOME, '.claude', 'settings.local.json')]) {
    try { const x = statSync(f); s[`claude-user:${f}`] = `${x.size}:${Math.round(x.mtimeMs)}`; } catch { /* absent */ }
  }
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
/** Existing evidence (files) that must stay exactly as it is: earlier QA-* and dev folders, earlier QA reports. */
function takeEvidence() {
  const s = {};
  for (const [k, v] of Object.entries(walk(QA_RUNS_BUG02, 6, {}, () => false, true))) s[`evidence:${k}`] = v;
  for (const [k, v] of Object.entries(walk(QA_EVIDENCE, 5, {}, (p) => /[\\/](\.guard|guard\.log)$/i.test(p), true))) s[`evidence:${k}`] = v;
  return s;
}

const snapFile = (input) => path.join(SNAP_DIR, `snapshot-${String(input.agent_id || input.session_id || 'unknown').replace(/[^\w-]/g, '_')}.json`);

function ensureSnapshot(input) {
  const f = snapFile(input);
  if (existsSync(f)) {
    try { start = JSON.parse(readFileSync(f, 'utf8')).start ?? null; } catch { start = null; }
    return;
  }
  mkdirSync(SNAP_DIR, { recursive: true });
  start = { runs: listRunFolders(), evidence: listEvidence() };
  writeFileSync(f, JSON.stringify({ taken: new Date().toISOString(), start, snapshot: takeSnapshot(), evidence: takeEvidence() }), 'utf8');
  log(`SNAPSHOT taken for ${input.agent_id || input.session_id}`);
}

function compareSnapshot(input) {
  const f = snapFile(input);
  if (!existsSync(f)) { log('STOP no snapshot (the subagent made no guarded call)'); return []; }
  const saved = JSON.parse(readFileSync(f, 'utf8'));
  const before = saved.snapshot;
  const after = takeSnapshot();
  const changed = [];
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[k] !== after[k]) changed.push(`${k} (${before[k] === undefined ? 'added' : after[k] === undefined ? 'removed' : 'changed'})`);
  }
  // earlier evidence: every file that existed must still be there unchanged (new files are fine)
  const evNow = takeEvidence();
  for (const [k, v] of Object.entries(saved.evidence || {})) if (evNow[k] !== v) changed.push(`${k} (${evNow[k] === undefined ? 'removed' : 'changed'})`);
  writeFileSync(f.replace(/\.json$/, '.diff.json'), JSON.stringify({ compared: new Date().toISOString(), changed }, null, 2), 'utf8');
  return changed;
}

// ------------------------------------------------------------------ stop audit

/** Links found inside the QA-* run folders made in this session (code run by QA could create them). */
function linksInNewRunFolders(input) {
  let st0 = null;
  try { st0 = JSON.parse(readFileSync(snapFile(input), 'utf8')).start ?? null; } catch { /* none */ }
  if (!st0) return [];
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
  for (const name of listRunFolders().filter((n) => !st0.runs.includes(n))) {
    const dir = path.join(QA_RUNS_BUG02, name);
    try { if (lstatSync(dir).isSymbolicLink()) { found.push(dir); continue; } } catch { continue; }
    scan(dir, 12);
  }
  for (const rel of listEvidence().filter((n) => !st0.evidence.includes(n))) {
    const p = path.join(QA_EVIDENCE, rel);
    try { if (lstatSync(p).isSymbolicLink()) { found.push(p); continue; } if (lstatSync(p).isDirectory()) scan(p, 12); } catch { /* gone */ }
  }
  return found;
}

function stopAudit(input) {
  const problems = [];
  const links = linksInNewRunFolders(input);
  if (links.length) problems.push(`links (junction/symlink) inside QA folders: ${links.slice(0, 10).join(', ')}`);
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

const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS']);
const HARMLESS_TOOLS = new Set(['TodoWrite', 'BashOutput', 'TaskOutput', 'ToolSearch']);

function pre(input) {
  if (!ROOT_OK) deny(`the Workspace root ${MAIN_REPO} is not the BIOTENSOR repository (no .git / AGENTS.md): failing closed.`);
  const tool = input.tool_name || '';
  const ti = input.tool_input || {};
  ensureSnapshot(input);
  if (READ_TOOLS.has(tool)) return checkRead(tool, ti);
  if (HARMLESS_TOOLS.has(tool)) return;
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return checkFile(ti);
  if (tool === 'Bash') return checkBash(String(ti.command ?? ''), input.cwd);
  if (tool === 'PowerShell') return checkPowerShell(String(ti.command ?? ''), input.cwd);
  deny(`the tool "${tool}" is not known to the QA guard, so it is refused (fail closed).`);
}

const mode = process.argv[2];
let input;
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {
  if (mode === 'pre') { process.stderr.write('biotensor-qa guard: could not read the tool call (failing closed).\n'); process.exit(2); }
  process.exit(0);
}
try {
  if (mode === 'stop') stopAudit(input);
  else pre(input);
} catch (e) {
  if (mode !== 'stop') {
    const reason = e instanceof Denied ? e.message : `guard error, failing closed: ${e.message}`;
    log(`DENY ${reason}`);
    process.stderr.write(`biotensor-qa guard: ${reason}\n`);
    process.exit(2);
  }
}
process.exit(0);
