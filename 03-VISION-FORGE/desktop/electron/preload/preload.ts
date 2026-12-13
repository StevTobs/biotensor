/**
 * Preload (sandboxed): the only bridge between the UI and the main process.
 * Exposes a fixed set of functions; no ipcRenderer, no Node.js objects reach the page.
 *
 * A sandboxed preload can only require('electron'), so this file must not import other modules at
 * runtime. Channel names are repeated here and checked against shared/ipc.ts by the type checker.
 */
import { contextBridge, ipcRenderer } from 'electron';
import type { AppInfo, ForgeBridge, ForgeResult, LicenseMethod, LicenseMethods } from '../../shared/ipc';

const IPC = {
  getAppInfo: 'forge:app:get-info',
  openExternal: 'forge:shell:open-external',
  rendererReady: 'forge:shell:renderer-ready',
  licenseCall: 'forge:license:call',
} as const satisfies typeof import('../../shared/ipc').IPC;

function call<M extends LicenseMethod>(
  method: M,
  params: LicenseMethods[M]['params'],
): Promise<ForgeResult<LicenseMethods[M]['result']>> {
  return ipcRenderer.invoke(IPC.licenseCall, method, params) as Promise<
    ForgeResult<LicenseMethods[M]['result']>
  >;
}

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
  license: Object.freeze({
    status: () => call('license.status', {}),
    refresh: () => call('license.refresh', {}),
    signIn: (email: string, password: string) => call('license.signIn', { email, password }),
    licenses: () => call('license.licenses', {}),
    signOut: () => call('license.signOut', {}),
    activate: (licenseId: string) => call('license.activate', { license_id: licenseId }),
    startTrial: () => call('license.startTrial', {}),
    deactivate: () => call('license.deactivate', {}),
    checkWorkflow: (nodes: { kind: string }[]) => call('license.checkWorkflow', { nodes }),
  }),
};

contextBridge.exposeInMainWorld('forge', Object.freeze(bridge));
