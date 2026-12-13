import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/base.css';
import './styles/shell.css';
import { AppShell } from './shell/AppShell';

const container = document.getElementById('root');
if (!container) throw new Error('root element missing');

createRoot(container).render(
  <StrictMode>
    <AppShell />
  </StrictMode>,
);

// Two frames later the first paint is on screen: let the main process close the splash.
requestAnimationFrame(() => requestAnimationFrame(() => window.forge?.shell.rendererReady()));
