import { LicenseGate } from './license/LicenseGate';
import { LicenseProvider } from './license/LicenseContext';
import { ProjectProvider } from './project/ProjectContext';
import { AppShell } from './shell/AppShell';

/** The application: licence check first (BT-04.01.02), then the shell (BT-04.01.01) with the open Project. */
export function App() {
  return (
    <LicenseProvider>
      <LicenseGate>
        <ProjectProvider>
          <AppShell />
        </ProjectProvider>
      </LicenseGate>
    </LicenseProvider>
  );
}
