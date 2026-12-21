/**
 * BT-06.03.10 Auto Update · BT-06.03.11 Update Signature Verification · BT-06.03.12 Rollback.
 *
 * The app reads a signed update manifest (07-SHARED/api-contracts/update-manifest.schema.json) published on
 * GitHub Releases. Nothing from the network is trusted until:
 *   1. the manifest's Ed25519 signature verifies with a public key pinned in forge.config.json (`update`),
 *      over the canonical JSON of the manifest without `signature`;
 *   2. the downloaded installer has exactly the size and SHA-256 written in that signed manifest
 *      (checked while downloading and again just before it runs).
 * Code Signing (Authenticode, BT-06.02.31) is not needed for this check, so it works before a certificate exists.
 *
 * Update: check at start-up and once a day → download in the background → the user chooses when to restart →
 * the NSIS installer runs silently over the installed copy (`--updated` keeps the AI engine, projects,
 * licence and settings) and starts the new version.
 * Rollback: the signed manifest lists earlier releases; the user can reinstall the newest one older than the
 * running version the same way. A failed install is noticed at the next start (`pending` in state.json).
 *
 * No Electron imports: everything outside (fetch, spawn, quit) is passed in, so this file is unit-tested.
 * Only version numbers leave the computer (the manifest request); nothing about the user or projects.
 */
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { ReleaseView, UpdatePhase, UpdateStatus } from '../../shared/ipc';

export const UPDATE_ERROR = {
  notConfigured: 'BT-UPD-0101',
  network: 'BT-UPD-0102',
  invalidManifest: 'BT-UPD-0103',
  badSignature: 'BT-UPD-0104',
  downloadFailed: 'BT-UPD-0105',
  integrity: 'BT-UPD-0106',
  diskSpace: 'BT-UPD-0107',
  installFailed: 'BT-UPD-0108',
  busy: 'BT-UPD-0109',
  nothingToInstall: 'BT-UPD-0110',
} as const;
export type UpdateErrorCode = (typeof UPDATE_ERROR)[keyof typeof UPDATE_ERROR];

export class UpdateError extends Error {
  constructor(
    readonly code: UpdateErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'UpdateError';
  }
}

export const MAX_MANIFEST_BYTES = 256 * 1024;
export const MAX_INSTALLER_BYTES = 2 * 1024 * 1024 * 1024;
const DISK_MARGIN_BYTES = 256 * 1024 * 1024;
const KEY_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const VERSION_RE = /^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$/;
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
export const INSTALLER_ARGS: readonly string[] = ['/S', '--updated', '--force-run'];

// ---------------------------------------------------------------- config

export interface UpdateConfig {
  manifestUrl: string;
  pinnedKeys: Readonly<Record<string, string>>;
}

function decodeBase64Url(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  return Buffer.from(value, 'base64url');
}

/** Is this URL one the updater may fetch? https only; plain http only to this computer, and only in tests. */
export function isAllowedUpdateUrl(raw: string, allowLoopback: boolean): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return allowLoopback && url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
}

/**
 * The `update` section of forge.config.json: `{ "manifest_url": "https://…", "pinned_keys": { id: key } }`.
 * Returns null when updates are not set up (no section, no key, or anything invalid): the app then says so
 * instead of trusting an unchecked source.
 */
export function parseUpdateConfig(doc: unknown, allowLoopback: boolean): UpdateConfig | null {
  if (!doc || typeof doc !== 'object') return null;
  const section = (doc as Record<string, unknown>)['update'];
  if (!section || typeof section !== 'object') return null;
  const s = section as Record<string, unknown>;
  const url = s['manifest_url'];
  const keys = s['pinned_keys'];
  if (typeof url !== 'string' || url.length > 1000 || !isAllowedUpdateUrl(url, allowLoopback)) return null;
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) return null;
  const pinned: Record<string, string> = {};
  for (const [id, value] of Object.entries(keys as Record<string, unknown>)) {
    if (!KEY_ID_RE.test(id) || typeof value !== 'string') return null;
    const raw = decodeBase64Url(value);
    if (!raw || raw.length !== 32) return null;
    pinned[id] = value;
  }
  if (Object.keys(pinned).length === 0) return null;
  return { manifestUrl: url, pinnedKeys: pinned };
}

// ---------------------------------------------------------------- manifest

export interface ReleaseInfo {
  version: string;
  releasedAt: string;
  notes: { th: string; en: string };
  installer: { url: string; size: number; sha256: string };
}

export interface UpdateManifest {
  product: string;
  issuedAt: string;
  latest: ReleaseInfo;
  previous: ReleaseInfo[];
  keyId: string;
}

/** Canonical JSON as signed: keys sorted, no whitespace, integers only. Same rule as the .btpkg manifest. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new UpdateError(UPDATE_ERROR.invalidManifest, 'only integers');
    return String(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(obj)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonicalJson(obj[k]))
        .join(',') +
      '}'
    );
  }
  throw new UpdateError(UPDATE_ERROR.invalidManifest, 'unsupported value');
}

export function parseVersion(v: string): [number, number, number] | null {
  const m = VERSION_RE.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** -1 / 0 / 1. Throws for anything that is not a plain x.y.z version. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) throw new UpdateError(UPDATE_ERROR.invalidManifest, 'version is not x.y.z');
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

const bad = (what: string): never => {
  throw new UpdateError(UPDATE_ERROR.invalidManifest, `update manifest: ${what}`);
};
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, allowed: string[], where: string): void => {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) bad(`unknown field ${where}.${k}`);
};
const isDate = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}T/.test(v);

function parseRelease(raw: unknown, where: string, allowLoopback: boolean): ReleaseInfo {
  if (!isObject(raw)) return bad(where);
  onlyKeys(raw, ['version', 'released_at', 'notes', 'installer'], where);
  const { version, released_at: releasedAt, notes, installer } = raw;
  if (typeof version !== 'string' || !parseVersion(version)) return bad(`${where}.version`);
  if (!isDate(releasedAt)) return bad(`${where}.released_at`);
  if (!isObject(notes)) return bad(`${where}.notes`);
  onlyKeys(notes, ['th', 'en'], `${where}.notes`);
  const { th, en } = notes;
  if (typeof th !== 'string' || typeof en !== 'string' || th.length > 2000 || en.length > 2000)
    return bad(`${where}.notes`);
  if (!isObject(installer)) return bad(`${where}.installer`);
  onlyKeys(installer, ['url', 'size', 'sha256'], `${where}.installer`);
  const { url, size, sha256 } = installer;
  if (typeof url !== 'string' || url.length > 1000 || !isAllowedUpdateUrl(url, allowLoopback))
    return bad(`${where}.installer.url`);
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > MAX_INSTALLER_BYTES)
    return bad(`${where}.installer.size`);
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return bad(`${where}.installer.sha256`);
  return { version, releasedAt, notes: { th, en }, installer: { url, size, sha256 } };
}

/**
 * Parses and verifies a manifest. The signature is checked before any other field is used; a manifest for
 * another product is refused (a valid Runtime manifest must not update Forge).
 */
export function verifyManifest(
  body: Buffer | string,
  config: UpdateConfig,
  product: string,
  allowLoopback = false,
): UpdateManifest {
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  if (bytes.length > MAX_MANIFEST_BYTES) bad('too large');
  let doc: unknown;
  try {
    doc = JSON.parse(bytes.toString('utf8'));
  } catch {
    return bad('not JSON');
  }
  if (!isObject(doc)) return bad('not an object');
  const sig = doc['signature'];
  if (!isObject(sig)) throw new UpdateError(UPDATE_ERROR.badSignature, 'update manifest is not signed');
  const { alg, key_id: keyId, value } = sig;
  if (alg !== 'Ed25519' || typeof keyId !== 'string' || typeof value !== 'string')
    throw new UpdateError(UPDATE_ERROR.badSignature, 'update manifest signature is malformed');
  const key = config.pinnedKeys[keyId];
  if (!key) throw new UpdateError(UPDATE_ERROR.badSignature, 'update manifest is signed with an unknown key');
  const sigBytes = decodeBase64Url(value);
  if (!sigBytes || sigBytes.length !== 64)
    throw new UpdateError(UPDATE_ERROR.badSignature, 'update manifest signature is malformed');
  const unsigned = { ...doc };
  delete unsigned['signature'];
  let ok: boolean;
  try {
    const publicKey = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(key, 'base64url')]),
      format: 'der',
      type: 'spki',
    });
    ok = verifySignature(null, Buffer.from(canonicalJson(unsigned), 'utf8'), publicKey, sigBytes);
  } catch {
    ok = false;
  }
  if (!ok) throw new UpdateError(UPDATE_ERROR.badSignature, 'update manifest signature does not verify');

  onlyKeys(
    doc,
    ['format_version', 'product', 'channel', 'issued_at', 'latest', 'previous', 'signature'],
    'manifest',
  );
  if (doc['format_version'] !== 1) bad('format_version is not 1');
  if (doc['product'] !== product) bad('it is for another product');
  if (doc['channel'] !== 'stable') bad('channel');
  if (!isDate(doc['issued_at'])) bad('issued_at');
  const latest = parseRelease(doc['latest'], 'latest', allowLoopback);
  const prevRaw = doc['previous'];
  if (!Array.isArray(prevRaw) || prevRaw.length > 10) return bad('previous');
  const previous = prevRaw.map((r, i) => parseRelease(r, `previous[${i}]`, allowLoopback));
  for (const p of previous)
    if (compareVersions(p.version, latest.version) >= 0) bad('previous must be older than latest');
  return { product, issuedAt: doc['issued_at'] as string, latest, previous, keyId };
}

// ---------------------------------------------------------------- download

export type FetchFn = (
  url: string,
  init: { signal: AbortSignal | null; redirect: 'follow'; headers: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  url: string;
  body: ReadableStream<Uint8Array> | null;
  headers: { get(name: string): string | null };
}>;

export function installerFileName(product: string, version: string): string {
  if (!parseVersion(version)) throw new UpdateError(UPDATE_ERROR.invalidManifest, 'bad version');
  const name = product === 'vision-forge' ? 'BIOTENSOR-Vision-Forge-Setup' : 'BIOTENSOR-Vision-Runtime-Setup';
  return `${name}-${version}.exe`;
}

export async function sha256OfFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** True when the file exists with the release's exact size and SHA-256. */
export async function isVerifiedInstaller(file: string, release: ReleaseInfo): Promise<boolean> {
  try {
    const st = await fs.stat(file);
    if (!st.isFile() || st.size !== release.installer.size) return false;
    return (await sha256OfFile(file)) === release.installer.sha256;
  } catch {
    return false;
  }
}

async function readLimited(
  stream: ReadableStream<Uint8Array>,
  limit: number,
  onChunk?: (chunk: Uint8Array) => Promise<void> | void,
): Promise<Buffer> {
  const parts: Buffer[] = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new UpdateError(UPDATE_ERROR.integrity, 'download is larger than expected');
    }
    if (onChunk) await onChunk(value);
    else parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}

export async function fetchManifest(
  fetchFn: FetchFn,
  config: UpdateConfig,
  product: string,
  appVersion: string,
  allowLoopback: boolean,
  signal?: AbortSignal,
): Promise<UpdateManifest> {
  let res: Awaited<ReturnType<FetchFn>>;
  try {
    res = await fetchFn(config.manifestUrl, {
      signal: signal ?? null,
      redirect: 'follow',
      headers: { Accept: 'application/json', 'User-Agent': `BIOTENSOR-Updater/${appVersion}` },
    });
  } catch {
    throw new UpdateError(UPDATE_ERROR.network, 'cannot reach the update server');
  }
  if (!isAllowedUpdateUrl(res.url || config.manifestUrl, allowLoopback))
    throw new UpdateError(UPDATE_ERROR.network, 'update server redirected to an address that is not allowed');
  if (!res.ok || !res.body)
    throw new UpdateError(UPDATE_ERROR.network, `update server answered ${res.status}`);
  let body: Buffer;
  try {
    body = await readLimited(res.body, MAX_MANIFEST_BYTES);
  } catch (e) {
    if (e instanceof UpdateError)
      throw new UpdateError(UPDATE_ERROR.invalidManifest, 'update manifest: too large');
    throw new UpdateError(UPDATE_ERROR.network, 'connection lost while reading the update manifest');
  }
  return verifyManifest(body, config, product, allowLoopback);
}

export interface DownloadOptions {
  fetch: FetchFn;
  release: ReleaseInfo;
  product: string;
  dir: string;
  appVersion: string;
  allowLoopback: boolean;
  signal?: AbortSignal | undefined;
  onProgress?: ((done: number, total: number) => void) | undefined;
  freeBytes?: ((dir: string) => Promise<number>) | undefined;
}

async function defaultFreeBytes(dir: string): Promise<number> {
  const st = await fs.statfs(dir);
  return st.bavail * st.bsize;
}

/**
 * Downloads the release's installer into `dir` and returns its path. Written to `<name>.part` while the size
 * and SHA-256 are checked, renamed only when both match; anything else removes the partial file.
 * The file name comes from the version, never from the URL.
 */
export async function downloadInstaller(o: DownloadOptions): Promise<string> {
  const { release } = o;
  await fs.mkdir(o.dir, { recursive: true });
  const target = path.join(o.dir, installerFileName(o.product, release.version));
  if (await isVerifiedInstaller(target, release)) return target;
  const free = await (o.freeBytes ?? defaultFreeBytes)(o.dir).catch(() => Number.POSITIVE_INFINITY);
  if (free < release.installer.size + DISK_MARGIN_BYTES)
    throw new UpdateError(UPDATE_ERROR.diskSpace, 'not enough free disk space for the update');
  let res: Awaited<ReturnType<FetchFn>>;
  try {
    res = await o.fetch(release.installer.url, {
      signal: o.signal ?? null,
      redirect: 'follow',
      headers: { 'User-Agent': `BIOTENSOR-Updater/${o.appVersion}` },
    });
  } catch {
    throw new UpdateError(UPDATE_ERROR.network, 'cannot reach the download server');
  }
  if (!isAllowedUpdateUrl(res.url || release.installer.url, o.allowLoopback))
    throw new UpdateError(
      UPDATE_ERROR.downloadFailed,
      'download redirected to an address that is not allowed',
    );
  if (!res.ok || !res.body)
    throw new UpdateError(UPDATE_ERROR.downloadFailed, `download answered ${res.status}`);
  const part = `${target}.part`;
  const handle = await fs.open(part, 'w');
  const hash = createHash('sha256');
  let done = 0;
  try {
    await readLimited(res.body, release.installer.size, async (chunk) => {
      hash.update(chunk);
      done += chunk.byteLength;
      await handle.write(chunk);
      o.onProgress?.(done, release.installer.size);
    });
    await handle.close();
    if (done !== release.installer.size)
      throw new UpdateError(UPDATE_ERROR.integrity, 'download is incomplete');
    if (hash.digest('hex') !== release.installer.sha256)
      throw new UpdateError(UPDATE_ERROR.integrity, 'downloaded file does not match the signed checksum');
    await fs.rm(target, { force: true });
    await fs.rename(part, target);
    return target;
  } catch (e) {
    await handle.close().catch(() => undefined);
    await fs.rm(part, { force: true }).catch(() => undefined);
    if (e instanceof UpdateError) throw e;
    throw new UpdateError(UPDATE_ERROR.network, 'connection lost during the download');
  }
}

/** Keeps only the installers still useful (the given versions) and removes leftovers. */
export async function pruneDownloads(dir: string, keepFiles: readonly string[]): Promise<void> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch {
    return;
  }
  const keep = new Set(keepFiles.map((f) => path.basename(f)));
  for (const n of names)
    if ((n.endsWith('.exe') || n.endsWith('.part')) && !keep.has(n))
      await fs.rm(path.join(dir, n), { force: true }).catch(() => undefined);
}

// ---------------------------------------------------------------- state across restarts

export interface PendingInstall {
  kind: 'update' | 'rollback';
  from: string;
  to: string;
  at: string;
}

interface StateFile {
  pending?: PendingInstall;
}

export async function readState(file: string): Promise<StateFile> {
  try {
    const raw = await fs.readFile(file, 'utf8');
    if (raw.length > 4096) return {};
    const doc = JSON.parse(raw) as unknown;
    if (!isObject(doc) || !isObject(doc['pending'])) return {};
    const p = doc['pending'];
    if (
      (p['kind'] === 'update' || p['kind'] === 'rollback') &&
      typeof p['from'] === 'string' &&
      typeof p['to'] === 'string' &&
      typeof p['at'] === 'string' &&
      parseVersion(p['from']) &&
      parseVersion(p['to'])
    )
      return { pending: { kind: p['kind'], from: p['from'], to: p['to'], at: p['at'] } };
    return {};
  } catch {
    return {};
  }
}

async function writeState(file: string, state: StateFile): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(state), 'utf8');
  await fs.rename(tmp, file);
}

// ---------------------------------------------------------------- the updater

export type { UpdatePhase, ReleaseView, UpdateStatus };

export interface UpdaterDeps {
  config: UpdateConfig | null;
  product: string;
  currentVersion: string;
  /** <userData>/updates */
  dir: string;
  fetch: FetchFn;
  allowLoopback: boolean;
  /** Starts the installer detached; resolves once it has started. */
  launchInstaller: (file: string, args: readonly string[]) => Promise<void>;
  /**
   * BUG-02: asked before the installer starts; resolves true when the app may close (unsaved annotation edits
   * saved, or the user chose to exit without saving). False = the user stayed: nothing is started.
   * Default: always true.
   */
  prepareQuit?: () => Promise<boolean>;
  /** The installer could not start after prepareQuit() said yes: the app stays open. */
  abortQuit?: () => void;
  quit: () => void;
  now?: () => Date;
  freeBytes?: ((dir: string) => Promise<number>) | undefined;
  log?: (level: 'info' | 'warn' | 'error', event: string, extra?: Record<string, unknown>) => void;
}

const view = (r: ReleaseInfo | null): ReleaseView | null =>
  r ? { version: r.version, releasedAt: r.releasedAt, notes: r.notes, size: r.installer.size } : null;

export class Updater {
  private manifest: UpdateManifest | null = null;
  private phase: UpdatePhase = 'idle';
  private progress: { done: number; total: number } | null = null;
  private target: 'update' | 'rollback' | null = null;
  private readyFile: string | null = null;
  private error: UpdateStatus['error'] = null;
  private lastChecked: string | null = null;
  private lastInstall: UpdateStatus['lastInstall'] = null;
  private busy = false;
  private abort: AbortController | null = null;

  constructor(private readonly d: UpdaterDeps) {}

  private get stateFile(): string {
    return path.join(this.d.dir, 'state.json');
  }
  private now(): Date {
    return this.d.now ? this.d.now() : new Date();
  }
  private log(level: 'info' | 'warn' | 'error', event: string, extra: Record<string, unknown> = {}): void {
    this.d.log?.(level, event, extra);
  }

  /** Call once at start-up: reports whether the install started before the restart worked. */
  async init(): Promise<void> {
    const { pending } = await readState(this.stateFile);
    if (!pending) return;
    const ok = pending.to === this.d.currentVersion;
    this.lastInstall = { kind: pending.kind, from: pending.from, to: pending.to, ok };
    this.log(ok ? 'info' : 'error', ok ? 'update_installed' : 'update_install_failed', { ...pending });
    if (!ok)
      this.error = {
        code: UPDATE_ERROR.installFailed,
        message: `version ${pending.to} was not installed; version ${this.d.currentVersion} is still in use`,
      };
    await writeState(this.stateFile, {}).catch(() => undefined);
    // Keep the installer of the running version (to repair) only; older downloads are removed.
    await pruneDownloads(this.d.dir, [installerFileName(this.d.product, this.d.currentVersion)]);
  }

  status(): UpdateStatus {
    const cur = this.d.currentVersion;
    const latest = this.newerRelease();
    return {
      configured: this.d.config !== null,
      current: cur,
      phase: this.phase,
      latest: view(latest),
      rollback: view(this.rollbackRelease()),
      progress: this.progress,
      target: this.target,
      error: this.error,
      lastChecked: this.lastChecked,
      lastInstall: this.lastInstall,
    };
  }

  private newerRelease(): ReleaseInfo | null {
    const m = this.manifest;
    return m && compareVersions(m.latest.version, this.d.currentVersion) > 0 ? m.latest : null;
  }

  private rollbackRelease(): ReleaseInfo | null {
    const m = this.manifest;
    if (!m) return null;
    const cur = this.d.currentVersion;
    const older = [m.latest, ...m.previous].filter((r) => compareVersions(r.version, cur) < 0);
    older.sort((a, b) => compareVersions(b.version, a.version));
    return older[0] ?? null;
  }

  private fail(e: unknown): void {
    const err =
      e instanceof UpdateError
        ? e
        : new UpdateError(UPDATE_ERROR.network, 'the update could not be completed');
    this.error = { code: err.code, message: err.message };
    this.phase = 'error';
    this.progress = null;
    this.log('warn', 'update_error', { code: err.code, message: err.message });
  }

  private async guard<T>(work: () => Promise<T>): Promise<T | null> {
    if (!this.d.config) {
      this.error = { code: UPDATE_ERROR.notConfigured, message: 'updates are not set up in this build' };
      return null;
    }
    if (this.busy) return null;
    this.busy = true;
    try {
      return await work();
    } catch (e) {
      this.fail(e);
      return null;
    } finally {
      this.busy = false;
    }
  }

  /** Reads and verifies the manifest. With `download`, a newer release is downloaded right away. */
  async check(download = false): Promise<UpdateStatus> {
    await this.guard(async () => {
      const config = this.d.config as UpdateConfig;
      this.phase = 'checking';
      this.error = null;
      this.manifest = await fetchManifest(
        this.d.fetch,
        config,
        this.d.product,
        this.d.currentVersion,
        this.d.allowLoopback,
      );
      this.lastChecked = this.now().toISOString();
      const newer = compareVersions(this.manifest.latest.version, this.d.currentVersion) > 0;
      this.phase = newer ? 'idle' : 'up-to-date';
      this.log('info', 'update_checked', { latest: this.manifest.latest.version, newer });
    });
    if (download && this.newerRelease() && this.phase !== 'error') await this.download('update');
    return this.status();
  }

  /** Downloads (and verifies) the update or the rollback installer. */
  async download(kind: 'update' | 'rollback' = 'update'): Promise<UpdateStatus> {
    await this.guard(async () => {
      const release = kind === 'update' ? this.newerRelease() : this.rollbackRelease();
      if (!release)
        throw new UpdateError(
          UPDATE_ERROR.nothingToInstall,
          kind === 'update' ? 'no newer version is available' : 'no earlier version is available',
        );
      this.phase = 'downloading';
      this.target = kind;
      this.readyFile = null;
      this.error = null;
      this.progress = { done: 0, total: release.installer.size };
      this.abort = new AbortController();
      const file = await downloadInstaller({
        fetch: this.d.fetch,
        release,
        product: this.d.product,
        dir: this.d.dir,
        appVersion: this.d.currentVersion,
        allowLoopback: this.d.allowLoopback,
        signal: this.abort.signal,
        freeBytes: this.d.freeBytes,
        onProgress: (done, total) => (this.progress = { done, total }),
      });
      this.readyFile = file;
      this.phase = 'ready';
      this.progress = null;
      this.log('info', 'update_downloaded', { kind, version: release.version });
    });
    this.abort = null;
    return this.status();
  }

  cancel(): void {
    this.abort?.abort();
  }

  /**
   * Runs the downloaded installer (checked again first) and quits so it can replace the app. The installer
   * starts the installed version when it finishes.
   */
  async install(): Promise<UpdateStatus> {
    await this.guard(async () => {
      const kind = this.target;
      const release =
        kind === 'update' ? this.newerRelease() : kind === 'rollback' ? this.rollbackRelease() : null;
      if (this.phase !== 'ready' || !this.readyFile || !release || !kind)
        throw new UpdateError(UPDATE_ERROR.nothingToInstall, 'nothing has been downloaded to install');
      if (!(await isVerifiedInstaller(this.readyFile, release)))
        throw new UpdateError(UPDATE_ERROR.integrity, 'the downloaded installer changed; download it again');
      // BUG-02: the app must be allowed to close before anything is started (edits saved or dropped by choice).
      if (!(await (this.d.prepareQuit?.() ?? Promise.resolve(true)))) {
        this.log('info', 'update_install_cancelled', { kind, to: release.version });
        return; // still 'ready': the user can install later
      }
      this.phase = 'installing';
      // BUG-02: once the close was granted, ANY failure before the installer runs (state file not writable,
      // installer not started) must give the close back to the guard, or later closes would go unasked.
      try {
        await writeState(this.stateFile, {
          pending: { kind, from: this.d.currentVersion, to: release.version, at: this.now().toISOString() },
        });
        await this.d.launchInstaller(this.readyFile, INSTALLER_ARGS);
      } catch {
        await writeState(this.stateFile, {}).catch(() => undefined);
        this.d.abortQuit?.();
        throw new UpdateError(UPDATE_ERROR.installFailed, 'the installer could not be started');
      }
      this.log('info', 'update_install_started', { kind, to: release.version });
      this.d.quit();
    });
    return this.status();
  }
}
