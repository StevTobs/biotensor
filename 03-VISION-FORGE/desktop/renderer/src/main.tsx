import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/base.css';
import './styles/shell.css';
import './styles/license.css';
import './styles/home.css';
import './styles/project.css';
import './styles/work.css';
import { App } from './App';

const container = document.getElementById('root');
if (!container) throw new Error('root element missing');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Two frames later the first paint is on screen: let the main process close the splash.
requestAnimationFrame(() => requestAnimationFrame(() => window.forge?.shell.rendererReady()));
