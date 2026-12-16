// BT-06.03.11 Update Signature: makes the signing key and the signed update manifest (forge-update.json).
// Run by the release owner on their own computer. The private key never goes into the repository, the
// installer, CI logs or GitHub: keep it offline (encrypted backup), like the licence signing key.
//
//   node scripts/update-sign.mjs keygen --out <folder outside the repo>
//       → <folder>/<key_id>.private.pem and prints key_id + public key for config/forge.config.production.json
//
//   node scripts/update-sign.mjs sign --key <file.private.pem> --installer release/BIOTENSOR-Vision-Forge-Setup-0.2.0.exe
//        --url https://github.com/StevTobs/biotensor/releases/download/forge-v0.2.0/BIOTENSOR-Vision-Forge-Setup-0.2.0.exe
//        --notes-th "…" --notes-en "…" [--previous <last forge-update.json>] [--out release/forge-update.json]
//       → the manifest for the new version; earlier versions from --previous stay listed for rollback.
//
// Format: 07-SHARED/api-contracts/update-manifest.schema.json. Verified by electron/main/updater.ts.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from 'node:crypto';
import { Buffer } from 'node:buffer';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PRODUCT = 'vision-forge';
const VERSION_RE = /^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$/;
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new Error('only integers');
    return String(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return (
    '{' +
    Object.keys(value)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k]))
      .join(',') +
    '}'
  );
}

const cmp = (a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  return 0;
};

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`unexpected argument ${a}`);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
    out[a.slice(2)] = v;
    i++;
  }
  return out;
}

const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

const rawPublicKey = (keyObject) =>
  createPublicKey(keyObject).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');

export function keygen(outDir, today = new Date()) {
  const dir = path.resolve(outDir);
  if (inside(dir, repoRoot)) throw new Error('refusing to write a private key inside the repository');
  mkdirSync(dir, { recursive: true });
  const stamp = today.toISOString().slice(0, 10).replaceAll('-', '');
  const keyId = `update-${stamp}-${randomBytes(3).toString('hex')}`;
  const { privateKey } = generateKeyPairSync('ed25519');
  const file = path.join(dir, `${keyId}.private.pem`);
  if (existsSync(file)) throw new Error('key file already exists');
  writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600, flag: 'wx' });
  return { keyId, publicKey: rawPublicKey(privateKey), file };
}

async function sha256(file) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

/** Builds and signs the manifest. `previous` is the last published manifest (already trusted by you). */
export async function buildManifest({
  keyFile,
  keyId,
  installer,
  url,
  version,
  notesTh,
  notesEn,
  previous,
  now = new Date(),
}) {
  if (!VERSION_RE.test(version)) throw new Error('version must be x.y.z');
  if (!/^https:\/\/[^\s@]+$/.test(url)) throw new Error('installer URL must be https');
  if (!notesTh || !notesEn) throw new Error('release notes in Thai and English are required');
  const privateKey = createPrivateKey(readFileSync(keyFile));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('not an Ed25519 key');
  const id = keyId ?? path.basename(keyFile).replace(/\.private\.pem$/, '');
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(id)) throw new Error('bad key id');
  const stamp = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const latest = {
    version,
    released_at: stamp,
    notes: { th: notesTh, en: notesEn },
    installer: { url, size: statSync(installer).size, sha256: await sha256(installer) },
  };
  let older = [];
  if (previous) {
    if (previous.product !== PRODUCT) throw new Error('--previous is for another product');
    older = [previous.latest, ...(previous.previous ?? [])].filter((r) => cmp(r.version, version) < 0);
    older.sort((a, b) => cmp(b.version, a.version));
    older = older.filter((r, i) => i === 0 || r.version !== older[i - 1].version).slice(0, 10);
  }
  const doc = {
    format_version: 1,
    product: PRODUCT,
    channel: 'stable',
    issued_at: stamp,
    latest,
    previous: older,
  };
  const message = Buffer.from(canonicalJson(doc), 'utf8');
  const value = sign(null, message, privateKey);
  if (!verify(null, message, createPublicKey(privateKey), value))
    throw new Error('signature self-check failed');
  return { ...doc, signature: { alg: 'Ed25519', key_id: id, value: value.toString('base64url') } };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const a = args(rest);
  if (cmd === 'keygen') {
    if (!a.out) throw new Error('--out <folder outside the repository> is required');
    const k = keygen(a.out);
    console.log(`private key: ${k.file}  (keep offline; never commit or upload)`);
    console.log('add to config/forge.config.production.json:');
    console.log(JSON.stringify({ update: { pinned_keys: { [k.keyId]: k.publicKey } } }, null, 2));
  } else if (cmd === 'sign') {
    for (const need of ['key', 'installer', 'url', 'notes-th', 'notes-en'])
      if (!a[need]) throw new Error(`--${need} is required`);
    const m = /-(\d+\.\d+\.\d+)\.exe$/.exec(path.basename(a.installer));
    const version = a.version ?? m?.[1];
    if (!version) throw new Error('--version is required (not found in the installer name)');
    const previous = a.previous ? JSON.parse(readFileSync(a.previous, 'utf8')) : null;
    const manifest = await buildManifest({
      keyFile: a.key,
      keyId: a['key-id'],
      installer: a.installer,
      url: a.url,
      version,
      notesTh: a['notes-th'],
      notesEn: a['notes-en'],
      previous,
    });
    const out = path.resolve(a.out ?? path.join(path.dirname(a.installer), 'forge-update.json'));
    writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
    console.log(
      `signed manifest for ${version} (rollback to: ${manifest.previous.map((r) => r.version).join(', ') || 'none'})`,
    );
    console.log(out);
  } else {
    console.log(
      'usage: update-sign.mjs keygen --out <dir> | sign --key <pem> --installer <exe> --url <https> --notes-th <t> --notes-en <t> [--previous <json>] [--out <json>]',
    );
    process.exitCode = 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`error: ${e.message}`);
    process.exitCode = 1;
  });
}
