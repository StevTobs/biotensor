; Uninstaller: remove the optional GPU pack (about 1.8 GB) on a real uninstall, not on an update.
; The Runtime Pro licence (license\license.dat) is kept, so a reinstall keeps working.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$LOCALAPPDATA\BIOTENSOR\VisionRuntime\gpu-pack"
  ${endIf}
!macroend
