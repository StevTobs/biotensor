// Development launcher: Vite dev server for the UI + TypeScript watch for main/preload + Electron.
// Development only: the installed app never reads VITE_DEV_SERVER_URL (app.isPackaged).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const electronPath = require('electron');

const tsc = spawn(
  process.execPath,
  [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.electron.json', '--watch', '--preserveWatchOutput'],
  {
    stdio: 'inherit',
  },
);
const server = await createServer({ configFile: 'vite.config.mts' });
await server.listen();
const url = server.resolvedUrls?.local[0] ?? 'http://localhost:5173/';

let app = null;
const stopAll = async () => {
  app?.kill();
  tsc.kill();
  await server.close();
  process.exit(0);
};
process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);

// Give the first tsc compile a moment, then start Electron.
setTimeout(() => {
  const env = { ...process.env, VITE_DEV_SERVER_URL: url };
  delete env.ELECTRON_RUN_AS_NODE;
  app = spawn(electronPath, ['.'], { stdio: 'inherit', env });
  app.on('exit', async (code) => {
    tsc.kill();
    await server.close();
    process.exit(code ?? 0);
  });
}, 2500);
