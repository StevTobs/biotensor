import { LicenseGate } from './license/LicenseGate';
import { LicenseProvider } from './license/LicenseContext';
import { ProjectProvider } from './project/ProjectContext';
import { AppShell } from './shell/AppShell';
import { CloseGuard } from './shell/CloseGuard';

/**
 * The application: licence check first (BT-04.01.02), then the shell (BT-04.01.01) with the open Project, and
 * the close guard that keeps unsaved annotation edits from being lost when the app closes (BUG-02).
 */
export function App() {
  return (
    <LicenseProvider>
      <LicenseGate>
        <ProjectProvider>
          <AppShell />
        </ProjectProvider>
      </LicenseGate>
      {/* BUG-02 P0: outside the licence gate, so unsaved edits are guarded on every screen */}
      <CloseGuard />
    </LicenseProvider>
  );
}
