import type { ForgeBridge } from '../../shared/ipc';

declare global {
  interface Window {
    /** Provided by the preload script; undefined when the UI runs outside Electron (unit tests). */
    readonly forge?: ForgeBridge;
  }
}

export {};
