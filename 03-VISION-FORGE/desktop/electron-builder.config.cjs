// BT-06.03 Installer config (electron-builder, MIT). Built by `npm run package` (scripts/package.mjs).
/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'tech.biotensor.visionforge',
  productName: 'BIOTENSOR Vision Forge',
  copyright: 'Copyright © BIOTENSOR',
  directories: { output: 'release', buildResources: 'assets/icon' },
  files: ['dist/**', 'dist-electron/**', 'assets/**', 'package.json', '!**/*.map'],
  extraResources: [
    { from: 'release/stage/python', to: 'python' },
    { from: 'release/stage/uv', to: 'uv' },
    { from: 'release/stage/ai', to: 'ai' },
    { from: 'release/stage/forge.config.json', to: 'forge.config.json' },
    // BT-06.02.21 Safe update: removes files the previous version shipped and this one does not
    { from: 'scripts/prune-install.py', to: 'prune-install.py' },
  ],
  asar: true,
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'assets/icon/biotensor-app-icon.ico',
    // BT-06.02.31 Code Signing is not done yet: Windows SmartScreen will warn on first run.
    signAndEditExecutable: true,
  },
  // BT-06.03.16 macOS Preview (Apple silicon). No Apple Developer ID yet: the app is ad-hoc signed in
  // scripts/after-pack.cjs and not notarized, so macOS asks the user to allow it once (Privacy & Security).
  mac: {
    target: [{ target: 'dmg', arch: ['arm64'] }],
    icon: 'assets/icon/biotensor-app-icon-1024.png',
    category: 'public.app-category.developer-tools',
    identity: null,
    hardenedRuntime: false,
    gatekeeperAssess: false,
    minimumSystemVersion: '12.0',
  },
  dmg: {
    artifactName: 'BIOTENSOR-Vision-Forge-${version}-mac-arm64-preview.${ext}',
  },
  afterPack: 'scripts/after-pack.cjs',
  nsis: {
    oneClick: false,
    perMachine: false, // per-user install: no administrator rights needed
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'BIOTENSOR Vision Forge',
    installerIcon: 'assets/icon/biotensor-app-icon.ico',
    uninstallerIcon: 'assets/icon/biotensor-app-icon.ico',
    // Preserve User Projects: projects live in the user's own folders and are never touched; the licence
    // and settings in AppData stay too, so a reinstall keeps working.
    deleteAppDataOnUninstall: false,
    include: 'scripts/installer.nsh',
    artifactName: 'BIOTENSOR-Vision-Forge-Setup-${version}.${ext}',
  },
};
