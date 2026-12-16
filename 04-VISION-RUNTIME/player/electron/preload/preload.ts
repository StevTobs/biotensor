/**
 * The only bridge between the sandboxed page and the main process: three channels, nothing else.
 *
 * A sandboxed preload can only require('electron'): this file must not import other modules at runtime.
 * The channel names are repeated here and checked against shared/ipc.ts by the type checker.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { Action, DirectMethod, IPC as IpcChannels, RuntimeBridge, RuntimeEvent } from '../../shared/ipc';

const CH = {
  call: 'runtime:call',
  action: 'runtime:action',
  event: 'runtime:event',
} as const satisfies typeof IpcChannels;

const bridge: RuntimeBridge = {
  call: (method: DirectMethod, params?: Record<string, unknown>) =>
    ipcRenderer.invoke(CH.call, method, params ?? {}),
  action: (action: Action) => ipcRenderer.invoke(CH.action, action),
  onEvent: (listener: (e: RuntimeEvent) => void) => {
    const handler = (_e: IpcRendererEvent, payload: RuntimeEvent): void => {
      listener(payload);
    };
    ipcRenderer.on(CH.event, handler);
    return () => ipcRenderer.removeListener(CH.event, handler);
  },
};

contextBridge.exposeInMainWorld('runtime', bridge);
