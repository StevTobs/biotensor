import { useEffect, useRef, useState } from 'react';
import type { AppInfo } from '../../../shared/ipc';
import { findRoute } from '../routes';
import { useHashRoute } from '../useHashRoute';
import { LicenseBanner } from '../license/LicenseGate';
import { LicensePanel } from '../license/LicensePanel';
import { useOptionalLicense } from '../license/LicenseContext';
import { HomeView } from '../views/HomeView';
import { PlaceholderView } from '../views/PlaceholderView';
import { Sidebar } from './Sidebar';
import { StatusBar } from './StatusBar';

export function AppShell() {
  const routeId = useHashRoute();
  const route = findRoute(routeId);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);
  const license = useOptionalLicense();

  useEffect(() => {
    const bridge = window.forge;
    if (!bridge) return;
    let cancelled = false;
    bridge.app
      .getInfo()
      .then((value) => {
        if (!cancelled) setInfo(value);
      })
      .catch(() => {
        /* the shell works without version info */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    document.title = `${route.label} · BIOTENSOR Vision Forge`;
    // Move focus to the content on navigation (screen readers announce the new page); not on first load.
    if (firstRender.current) firstRender.current = false;
    else mainRef.current?.focus();
  }, [route]);

  return (
    <div className="shell">
      <Sidebar current={routeId} />
      <main ref={mainRef} className="shell__main" tabIndex={-1} aria-labelledby="page-title">
        <header className="shell__header">
          <h1 id="page-title" className="bt-h2">
            {route.label}
          </h1>
          <span className="shell__project" data-testid="project-name">
            ยังไม่ได้เปิด Project
          </span>
        </header>
        {license && <LicenseBanner />}
        {license && route.id === 'settings' && <LicensePanel />}
        {route.id === 'home' ? <HomeView license={license} info={info} /> : <PlaceholderView route={route} />}
      </main>
      <StatusBar info={info} license={license} />
    </div>
  );
}
