/**
 * The open Project (BT-04.01.05). The engine host holds the Project and its lock; the UI keeps a copy of its
 * summary. After a UI reload the engine is asked which Project is still open, so nothing is lost.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ForgeError, OpenProjectInfo } from '../../../shared/ipc';

export interface ProjectContextValue {
  current: OpenProjectInfo | null;
  busy: boolean;
  error: ForgeError | null;
  /** Opens a Project folder (picked in the dialog or created in this session). */
  open: (path: string) => Promise<boolean>;
  /** Shows the folder dialog, then opens the chosen Project. */
  chooseAndOpen: () => Promise<boolean>;
  close: () => Promise<void>;
  clearError: () => void;
}

const ProjectContext = createContext<ProjectContextValue | null>(null);

export function ProjectProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<OpenProjectInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ForgeError | null>(null);

  useEffect(() => {
    const bridge = window.forge?.project;
    if (!bridge) return;
    const run = { cancelled: false };
    void bridge.current().then((res) => {
      if (!run.cancelled && res.ok && res.value) setCurrent(res.value);
    });
    return () => {
      run.cancelled = true;
    };
  }, []);

  const open = useCallback(async (path: string): Promise<boolean> => {
    const bridge = window.forge?.project;
    if (!bridge) return false;
    setBusy(true);
    setError(null);
    try {
      const res = await bridge.open(path);
      if (res.ok) {
        setCurrent(res.value);
        return true;
      }
      setError(res.error);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const chooseAndOpen = useCallback(async (): Promise<boolean> => {
    const picked = await window.forge?.project.chooseProject();
    return picked ? open(picked) : false;
  }, [open]);

  const close = useCallback(async (): Promise<void> => {
    const bridge = window.forge?.project;
    if (!bridge) return;
    setBusy(true);
    try {
      const res = await bridge.close();
      if (res.ok) setCurrent(null);
      else setError(res.error);
    } finally {
      setBusy(false);
    }
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const value = useMemo(
    () => ({ current, busy, error, open, chooseAndOpen, close, clearError }),
    [current, busy, error, open, chooseAndOpen, close, clearError],
  );
  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}

/** null outside the provider (e.g. a view rendered alone in a test). */
export function useOptionalProject(): ProjectContextValue | null {
  return useContext(ProjectContext);
}
