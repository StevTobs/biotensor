/**
 * IPC contract between the Electron main process and the renderer (BT-04.01.01).
 * The renderer never gets Node.js access: it can only call the functions listed in `ForgeBridge`,
 * exposed by the preload script through contextBridge. Main validates every message.
 */

export const IPC = {
  getAppInfo: 'forge:app:get-info',
  openExternal: 'forge:shell:open-external',
  rendererReady: 'forge:shell:renderer-ready',
} as const;

export type IpcChannel = (typeof IPC)[keyof typeof IPC];

export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  chrome: string;
  platform: string;
  arch: string;
  /** true when running from the development server (never in an installed build). */
  development: boolean;
}

export interface ForgeBridge {
  readonly app: {
    getInfo(): Promise<AppInfo>;
  };
  readonly shell: {
    /** Opens an allow-listed https URL in the system browser. Resolves false when refused. */
    openExternal(url: string): Promise<boolean>;
    /** Tells the main process the UI has rendered, so the splash screen can close. */
    rendererReady(): void;
  };
}
