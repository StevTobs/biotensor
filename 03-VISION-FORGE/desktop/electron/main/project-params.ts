/**
 * Project requests from the renderer (BT-04.01.04 Create, BT-04.01.05 Open, BT-04.01.06 Recent).
 *
 * The renderer is untrusted input. It may only create a Project inside a folder the user chose: the default
 * Projects folder or one picked in the system folder dialog during this session. Any other path is refused,
 * so a compromised page cannot write into arbitrary locations. The engine host validates everything again.
 */
import * as path from 'node:path';
import type { CreateProjectRequest, ProjectTask, ProjectUpdate } from '../../shared/ipc';

export const PROJECT_TASKS: readonly ProjectTask[] = ['classification', 'detection', 'instance-segmentation'];
export const PROJECT_CREATE_TIMEOUT_MS = 30_000;
/** Opening checks the database (quick_check): allow for a large Project on a slow disk. */
export const PROJECT_OPEN_TIMEOUT_MS = 60_000;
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

/** Accepts only { name?, task? } with sane values; the engine validates the name itself. */
export function sanitizeProjectUpdate(raw: unknown): ProjectUpdate | null {
  if (!isRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length === 0 || keys.some((k) => k !== 'name' && k !== 'task')) return null;
  const out: ProjectUpdate = {};
  if ('name' in raw) {
    const { name } = raw;
    if (typeof name !== 'string' || name.length === 0 || name.length > NAME_MAX * 2) return null;
    out.name = name;
  }
  if ('task' in raw) {
    const { task } = raw;
    if (typeof task !== 'string' || !(PROJECT_TASKS as readonly string[]).includes(task)) return null;
    out.task = task as ProjectTask;
  }
  return out;
}

/** Returns the folder to open, or null unless the user picked it or it was created / opened this session. */
export function sanitizeOpenProject(raw: unknown, projects: ProjectLocations): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > PATH_MAX || raw.includes('\0')) return null;
  return projects.isAllowed(raw) ? path.resolve(raw) : null;
}

/** Picks the Project path out of an engine result, so the UI may open it later. */
export function projectPathOf(value: unknown): string | null {
  return isRecord(value) && typeof value['path'] === 'string' && path.isAbsolute(value['path'])
    ? value['path']
    : null;
}

/** Paths of a `project.recent` result, so the UI may open or forget them. */
export function recentPathsOf(value: unknown): string[] {
  if (!isRecord(value) || !Array.isArray(value['projects'])) return [];
  return (value['projects'] as unknown[]).map(projectPathOf).filter((p): p is string => p !== null);
}
