/**
 * BT-06.03.10 / 06.03.11: install an update the user downloaded from the website.
 * The expected file comes from the engine host's verified offer (signature, expiry, no downgrade checked there),
 * never from the renderer. The file must match that offer's SHA-256 and size before it is started.
 */
import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import type { UpdateOffer } from '../../shared/ipc';

export type InstallerCheck =
  { ok: true } | { ok: false; reason: 'no_installer' | 'size' | 'checksum' | 'unreadable' };

export async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export function installerFor(offer: UpdateOffer, platform: string): UpdateOffer['files'][number] | null {
  return offer.files.find((f) => f.platform === platform) ?? null;
}

export async function checkInstaller(
  file: string,
  offer: UpdateOffer,
  platform: string,
): Promise<InstallerCheck> {
  const expected = installerFor(offer, platform);
  if (!expected || !/^[0-9a-f]{64}$/.test(expected.sha256)) return { ok: false, reason: 'no_installer' };
  try {
    const st = await fs.stat(file);
    if (!st.isFile() || st.size !== expected.size) return { ok: false, reason: 'size' };
    return (await sha256File(file)) === expected.sha256 ? { ok: true } : { ok: false, reason: 'checksum' };
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
}
