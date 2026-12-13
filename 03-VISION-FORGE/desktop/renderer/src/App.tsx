import { LicenseGate } from './license/LicenseGate';
import { LicenseProvider } from './license/LicenseContext';
import { AppShell } from './shell/AppShell';

/** The application: licence check first (BT-04.01.02), then the shell (BT-04.01.01). */
export function App() {
  return (
    <LicenseProvider>
      <LicenseGate>
        <AppShell />
      </LicenseGate>
    </LicenseProvider>
  );
}
