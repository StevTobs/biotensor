/**
 * Licence state for the whole UI (BT-04.01.02). The engine host decides everything from the signed lease;
 * this context only holds its answer. Feature checks read `features` / `limits`, which are the SDK's
 * `status.has()` / `status.limit()` results; the edition name is never used to allow or block anything.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ForgeError, ForgeResult, LicenseStatus } from '../../../shared/ipc';

export const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000; // the SDK only contacts the server when a refresh is due

export interface LicenseContextValue {
  status: LicenseStatus | null;
  /** The engine could not answer (not started, crashed, timed out). */
  engineError: ForgeError | null;
  loading: boolean;
  /**
   * Re-reads the status; contacts the server only when a refresh is due, or always with force=true
   * ("Check License now"). Returns the error, if any.
   */
  refresh: (force?: boolean) => Promise<ForgeError | null>;
  /** Stores a status returned by an action (activate, deactivate...). */
  apply: (status: LicenseStatus) => void;
}

const NO_BRIDGE: ForgeError = { code: 'BT-ENG-0001', message: 'bridge missing' };

const LicenseContext = createContext<LicenseContextValue | null>(null);

export function isEngineError(error: ForgeError): boolean {
  return error.code.startsWith('BT-ENG-000');
}

export function LicenseProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<LicenseStatus | null>(null);
  const [engineError, setEngineError] = useState<ForgeError | null>(null);
  const [loading, setLoading] = useState(true);

  const handle = useCallback((result: ForgeResult<LicenseStatus>): ForgeError | null => {
    if (result.ok) {
      setStatus(result.value);
      setEngineError(null);
      return null;
    }
    if (isEngineError(result.error)) setEngineError(result.error);
    return result.error;
  }, []);

  const refresh = useCallback(
    async (force = false): Promise<ForgeError | null> => {
      const bridge = window.forge;
      if (!bridge) {
        setEngineError(NO_BRIDGE);
        setLoading(false);
        return NO_BRIDGE;
      }
      try {
        // Local status first (instant, offline), then a refresh that goes online only when it is due.
        const local = handle(await bridge.license.status());
        if (local) return local;
        setLoading(false);
        const err = handle(await bridge.license.refresh(force));
        // A forced check can end in an error that still changed the licence on this computer (seat reset,
        // revoked): show the stored status as it is now, and return the error for the message.
        if (err && force && !isEngineError(err)) handle(await bridge.license.status());
        return err;
      } catch {
        setEngineError(NO_BRIDGE);
        return NO_BRIDGE;
      } finally {
        setLoading(false);
      }
    },
    [handle],
  );

  useEffect(() => {
    // First check right after mount, then on a schedule (state is set from the async results only).
    const first = window.setTimeout(() => void refresh(), 0);
    const timer = window.setInterval(() => void refresh(), REFRESH_INTERVAL_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [refresh]);

  const apply = useCallback((s: LicenseStatus) => {
    setStatus(s);
    setEngineError(null);
  }, []);

  const value = useMemo(
    () => ({ status, engineError, loading, refresh, apply }),
    [status, engineError, loading, refresh, apply],
  );
  return <LicenseContext.Provider value={value}>{children}</LicenseContext.Provider>;
}

export function useLicense(): LicenseContextValue {
  const ctx = useContext(LicenseContext);
  if (!ctx) throw new Error('useLicense must be used inside LicenseProvider');
  return ctx;
}

/** Optional variant for components that also render outside the provider (e.g. in isolated tests). */
export function useOptionalLicense(): LicenseContextValue | null {
  return useContext(LicenseContext);
}

/** SDK `status.has(feature)` result; false when unknown or the licence is not usable. */
export function can(status: LicenseStatus | null, feature: string): boolean {
  return status?.features[feature] === true;
}

/** SDK `status.limit(feature)` result; -1 = unlimited, 0 = not allowed or unknown. */
export function limitOf(status: LicenseStatus | null, feature: string): number {
  return status?.limits[feature] ?? 0;
}
