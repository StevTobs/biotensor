/**
 * Preload (sandboxed): the only bridge between the UI and the main process.
 * Exposes a fixed set of functions; no ipcRenderer, no Node.js objects reach the page.
 *
 * A sandboxed preload can only require('electron'), so this file must not import other modules at
 * runtime. Channel names are repeated here and checked against shared/ipc.ts by the type checker.
 */
import { contextBridge, ipcRenderer } from 'electron';
import type { AppInfo, ForgeBridge } from '../../shared/ipc';

const IPC = {
  getAppInfo: 'forge:app:get-info',
  openExternal: 'forge:shell:open-external',
  rendererReady: 'forge:shell:renderer-ready',
} as const satisfies typeof import('../../shared/ipc').IPC;

const bridge: ForgeBridge = {
  app: Object.freeze({
    getInfo: () => ipcRenderer.invoke(IPC.getAppInfo) as Promise<AppInfo>,
  }),
  shell: Object.freeze({
    openExternal: (url: string) => ipcRenderer.invoke(IPC.openExternal, url) as Promise<boolean>,
    rendererReady: () => {
      ipcRenderer.send(IPC.rendererReady);
    },
  }),
};

contextBridge.exposeInMainWorld('forge', Object.freeze(bridge));
