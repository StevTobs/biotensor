// Types for scripts/update-sign.mjs (used by tests/unit/updater.test.ts).
export function canonicalJson(value: unknown): string;
export function keygen(outDir: string, today?: Date): { keyId: string; publicKey: string; file: string };
export function buildManifest(options: {
  keyFile: string;
  keyId?: string;
  installer: string;
  url: string;
  version: string;
  notesTh: string;
  notesEn: string;
  previous?: unknown;
  now?: Date;
}): Promise<Record<string, unknown> & { previous: { version: string }[] }>;
