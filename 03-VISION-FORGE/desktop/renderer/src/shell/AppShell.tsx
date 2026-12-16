import { useEffect, useRef, useState } from 'react';
import type { AppInfo } from '../../../shared/ipc';
import { findRoute, routeLabel } from '../routes';
import { useLang, useT } from '../i18n';
import { useHashRoute } from '../useHashRoute';
import { LicenseBanner } from '../license/LicenseGate';
import { LicensePanel } from '../license/LicensePanel';
import { useOptionalLicense } from '../license/LicenseContext';
import { useOptionalProject } from '../project/ProjectContext';
import { AnnotationView } from '../views/AnnotationView';
import { DatasetView, NoProject } from '../views/DatasetView';
import { EvaluationView } from '../views/EvaluationView';
import { HardwareView } from '../views/HardwareView';
import { ExportView } from '../views/ExportView';
import { HomeView } from '../views/HomeView';
import { PlaceholderView } from '../views/PlaceholderView';
import { WorkflowView } from '../views/WorkflowView';
import { ProjectSettingsView } from '../views/ProjectSettingsView';
import { TrainingView } from '../views/TrainingView';
import { Sidebar } from './Sidebar';
import { StatusBar } from './StatusBar';
import { AppSettingsView } from '../settings/AppSettingsView';
import { SystemLogs } from '../settings/SystemLogs';
import { UpdatePanel } from '../settings/UpdatePanel';

/** Pages that work on the open Project; each is remounted when another Project opens. */
const WORK_ROUTES = new Set(['dataset', 'annotation', 'training', 'evaluation', 'export', 'workflow']);

export function AppShell() {
  const routeId = useHashRoute();
  const route = findRoute(routeId);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);
  const license = useOptionalLicense();
  const project = useOptionalProject()?.current ?? null;
  const tr = useT();
  const label = routeLabel(route, useLang());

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
    document.title = project
      ? `${label} · ${project.name} · BIOTENSOR Vision Forge`
      : `${label} · BIOTENSOR Vision Forge`;
  }, [label, project]);

  useEffect(() => {
    // Move focus to the content on navigation (screen readers announce the new page); not on first load.
    if (firstRender.current) firstRender.current = false;
    else mainRef.current?.focus();
  }, [route, project]);

  return (
    <div className="shell">
      <Sidebar current={routeId} />
      <main ref={mainRef} className="shell__main" tabIndex={-1} aria-labelledby="page-title">
        <header className="shell__header">
          <h1 id="page-title" className="bt-h2">
            {label}
          </h1>
          <span className="shell__project" data-testid="project-name" title={project?.path}>
            {project ? (
              <>
                Project: <strong>{project.name}</strong>
                {project.read_only && (
                  <span className="bt-badge bt-badge--warning">{tr('อ่านอย่างเดียว', 'Read-only')}</span>
                )}
              </>
            ) : (
              tr('ยังไม่ได้เปิด Project', 'No Project open')
            )}
          </span>
        </header>
        {license && <LicenseBanner />}
        {license && route.id === 'settings' && <LicensePanel />}
        {route.id === 'settings' && <AppSettingsView info={info} />}
        {route.id === 'settings' && <UpdatePanel />}
        {route.id === 'settings' && <SystemLogs />}
        {route.id === 'home' ? (
          <HomeView license={license} info={info} />
        ) : route.id === 'hardware' ? (
          <HardwareView />
        ) : route.id === 'project' ? (
          <ProjectSettingsView license={license} />
        ) : WORK_ROUTES.has(route.id) && !project ? (
          <NoProject what={`หน้า ${route.label}`} />
        ) : route.id === 'dataset' && project ? (
          <DatasetView key={project.path} project={project} />
        ) : route.id === 'annotation' && project ? (
          <AnnotationView key={project.path} project={project} license={license?.status ?? null} />
        ) : route.id === 'training' && project ? (
          <TrainingView key={project.path} project={project} license={license} />
        ) : route.id === 'evaluation' && project ? (
          <EvaluationView key={project.path} project={project} license={license} />
        ) : route.id === 'export' && project ? (
          <ExportView key={project.path} project={project} license={license} />
        ) : route.id === 'workflow' && project ? (
          <WorkflowView key={project.path} project={project} license={license} />
        ) : route.id === 'settings' ? null : (
          <PlaceholderView route={route} />
        )}
      </main>
      <StatusBar info={info} license={license} />
    </div>
  );
}
