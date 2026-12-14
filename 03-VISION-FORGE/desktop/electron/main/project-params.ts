/**
 * Project creation requests from the renderer (BT-04.01.04).
 *
 * The renderer is untrusted input. It may only create a Project inside a folder the user chose: the default
 * Projects folder or one picked in the system folder dialog during this session. Any other path is refused,
 * so a compromised page cannot write into arbitrary locations. The engine host validates everything again.
 */
import * as path from 'node:path';
import type { CreateProjectRequest, ProjectTask } from '../../shared/ipc';

export const PROJECT_TASKS: readonly ProjectTask[] = ['classification', 'detection', 'instance-segmentation'];
export const PROJECT_CREATE_TIMEOUT_MS = 30_000;
export const DEFAULT_PROJECTS_FOLDER = 'BIOTENSOR Projects';
const NAME_MAX = 80;
const PATH_MAX = 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Folders the user has allowed for new Projects in this session. */
export class ProjectLocations {
  private readonly allowed = new Set<string>();

  constructor(private readonly platform: NodeJS.Platform = process.platform) {}

  private key(folder: string): string {
    const resolved = path.resolve(folder);
    return this.platform === 'win32' || this.platform === 'darwin' ? resolved.toLowerCase() : resolved;
  }

  allow(folder: string): string {
    const resolved = path.resolve(folder);
    this.allowed.add(this.key(resolved));
    return resolved;
  }

  isAllowed(folder: string): boolean {
    return path.isAbsolute(folder) && this.allowed.has(this.key(folder));
  }
}

/** Returns the request to send to the engine, or null when it must be refused. */
export function sanitizeCreateProject(
  raw: unknown,
  locations: ProjectLocations,
): CreateProjectRequest | null {
  if (!isRecord(raw)) return null;
  const { name, task, location } = raw;
  if (typeof name !== 'string' || name.length === 0 || name.length > NAME_MAX * 2) return null;
  if (typeof task !== 'string' || !(PROJECT_TASKS as readonly string[]).includes(task)) return null;
  if (typeof location !== 'string' || location.length === 0 || location.length > PATH_MAX) return null;
  if (location.includes('\0') || !locations.isAllowed(location)) return null;
  return { name, task: task as ProjectTask, location: path.resolve(location) };
}
