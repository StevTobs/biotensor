/**
 * The open Project (BT-04.01.05) and the list of recent Projects (BT-04.01.06). The engine host holds the Project and its lock; the UI keeps a copy of its
 * summary. After a UI reload the engine is asked which Project is still open, so nothing is lost.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type {
  ForgeError,
  ForgeResult,
  OpenProjectInfo,
  ProjectUpdate,
  RecentProject,
} from '../../../shared/ipc';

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
  /** Projects opened on this computer, newest first; null until loaded. */
  recent: RecentProject[] | null;
  refreshRecent: () => Promise<void>;
  /** Removes an entry from the list (the Project folder is not touched). */
  forgetRecent: (path: string) => Promise<void>;
  /** Renames the open Project and / or changes its task (BT-04.01.07). */
  update: (changes: ProjectUpdate) => Promise<ForgeResult<OpenProjectInfo>>;
}

const ProjectContext = createContext<ProjectContextValue | null>(null);

export function ProjectProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<OpenProjectInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ForgeError | null>(null);
  const [recent, setRecent] = useState<RecentProject[] | null>(null);

  const refreshRecent = useCallback(async (): Promise<void> => {
    const res = await window.forge?.project.recent();
    if (res?.ok) setRecent(res.value.projects);
  }, []);

  useEffect(() => {
    const bridge = window.forge?.project;
    if (!bridge) return;
    const run = { cancelled: false };
    void bridge.recent().then((res) => {
      if (!run.cancelled && res.ok) setRecent(res.value.projects);
    });
    return () => {
      run.cancelled = true;
    };
  }, []);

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

  const open = useCallback(
    async (path: string): Promise<boolean> => {
      const bridge = window.forge?.project;
      if (!bridge) return false;
      setBusy(true);
      setError(null);
      try {
        const res = await bridge.open(path);
        if (res.ok) {
          setCurrent(res.value);
          void refreshRecent();
          return true;
        }
        setError(res.error);
        void refreshRecent(); // e.g. the folder has gone: the list shows it as unavailable
        return false;
      } finally {
        setBusy(false);
      }
    },
    [refreshRecent],
  );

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
      if (res.ok) {
        setCurrent(null);
        void refreshRecent();
      } else setError(res.error);
    } finally {
      setBusy(false);
    }
  }, [refreshRecent]);

  const forgetRecent = useCallback(
    async (path: string): Promise<void> => {
      await window.forge?.project.forgetRecent(path);
      await refreshRecent();
    },
    [refreshRecent],
  );

  const update = useCallback(
    async (changes: ProjectUpdate): Promise<ForgeResult<OpenProjectInfo>> => {
      const bridge = window.forge?.project;
      if (!bridge) return { ok: false, error: { code: 'BT-ENG-0001', message: 'engine unavailable' } };
      const res = await bridge.update(changes);
      if (res.ok) {
        setCurrent(res.value);
        void refreshRecent();
      }
      return res;
    },
    [refreshRecent],
  );

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const value = useMemo(
    () => ({
      current,
      busy,
      error,
      open,
      chooseAndOpen,
      close,
      clearError,
      recent,
      refreshRecent,
      forgetRecent,
      update,
    }),
    [
      current,
      busy,
      error,
      open,
      chooseAndOpen,
      close,
      clearError,
      recent,
      refreshRecent,
      forgetRecent,
      update,
    ],
  );
  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}

/** null outside the provider (e.g. a view rendered alone in a test). */
export function useOptionalProject(): ProjectContextValue | null {
  return useContext(ProjectContext);
}
