// Vision Runtime Player installer (electron-builder, MIT). Built by `npm run package` (scripts/package.mjs).
// Same choices as Vision Forge (03-VISION-FORGE/desktop/electron-builder.config.cjs).
/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'tech.biotensor.visionruntime',
  productName: 'BIOTENSOR Vision Runtime',
  copyright: 'Copyright © BIOTENSOR',
  directories: { output: 'release', buildResources: 'assets/icon' },
  files: ['dist/**', 'dist-electron/**', 'assets/**', 'package.json', '!**/*.map'],
  extraResources: [
    { from: 'release/stage/python', to: 'python' },
    { from: 'release/stage/uv', to: 'uv' },
    { from: 'release/stage/runtime.config.json', to: 'runtime.config.json' },
    // BT-06.02.21 safe update: removes files an older version shipped, after the new ones are in place
    { from: 'scripts/prune-install.py', to: 'prune-install.py' },
  ],
  // writes resources/install-files.txt (the list prune-install.py compares against on the next update)
  afterPack: 'scripts/after-pack.cjs',
  asar: true,
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'assets/icon/biotensor-app-icon.ico',
    // Code Signing (BT-06.02.31) is not done yet: Windows SmartScreen warns on first run.
    signAndEditExecutable: true,
  },
  nsis: {
    oneClick: false,
    perMachine: false, // per-user install: no administrator rights needed
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'BIOTENSOR Vision Runtime',
    installerIcon: 'assets/icon/biotensor-app-icon.ico',
    uninstallerIcon: 'assets/icon/biotensor-app-icon.ico',
    // the Runtime Pro licence and the user's results stay; the GPU pack is removed (scripts/installer.nsh)
    deleteAppDataOnUninstall: false,
    include: 'scripts/installer.nsh',
    artifactName: 'BIOTENSOR-Vision-Runtime-Setup-${version}.${ext}',
  },
};
