/**
 * Validation of licensing calls coming from the renderer (BT-04.01.02).
 * The renderer is treated as untrusted input: only listed methods with well-formed parameters are passed
 * on to the engine host, which validates them again.
 */
import type { LicenseMethod } from '../../shared/ipc';

export const LICENSE_METHODS: readonly LicenseMethod[] = [
  'license.status',
  'license.refresh',
  'license.signIn',
  'license.licenses',
  'license.signOut',
  'license.activate',
  'license.startTrial',
  'license.deactivate',
  'license.checkWorkflow',
  'license.checkUpdate',
];

/** Network calls can wait for the server's 10 s timeout and the SDK's activation retries. */
export const LICENSE_TIMEOUT_MS: Readonly<Record<LicenseMethod, number>> = {
  'license.status': 10_000,
  'license.refresh': 30_000,
  'license.signIn': 30_000,
  'license.licenses': 30_000,
  'license.signOut': 10_000,
  'license.activate': 60_000,
  'license.startTrial': 60_000,
  'license.deactivate': 30_000,
  'license.checkWorkflow': 10_000,
  'license.checkUpdate': 30_000,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_NODES = 1000;

export function isLicenseMethod(value: unknown): value is LicenseMethod {
  return typeof value === 'string' && (LICENSE_METHODS as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Returns the parameters to send, or null when the call must be refused. */
export function sanitizeLicenseParams(method: LicenseMethod, raw: unknown): Record<string, unknown> | null {
  const params = raw === undefined ? {} : raw;
  if (!isRecord(params)) return null;
  switch (method) {
    case 'license.signIn': {
      const { email, password } = params;
      if (typeof email !== 'string' || email.trim().length < 3 || email.length > 254) return null;
      if (typeof password !== 'string' || password.length < 1 || password.length > 1024) return null;
      return { email: email.trim(), password };
    }
    case 'license.activate': {
      const id = params['license_id'];
      if (typeof id !== 'string' || !UUID.test(id)) return null;
      return { license_id: id };
    }
    case 'license.checkWorkflow': {
      const nodes = params['nodes'];
      if (!Array.isArray(nodes) || nodes.length > MAX_NODES) return null;
      const clean: { kind: string }[] = [];
      for (const node of nodes as unknown[]) {
        if (!isRecord(node) || typeof node['kind'] !== 'string' || node['kind'].length > 64) return null;
        clean.push({ kind: node['kind'] }); // only the node type is needed; nothing else leaves the UI
      }
      return { nodes: clean };
    }
    case 'license.checkUpdate': {
      const channel = params['channel'];
      if (channel === undefined) return {};
      return channel === 'stable' || channel === 'beta' ? { channel } : null;
    }
    default:
      return {};
  }
}
