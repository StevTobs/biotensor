; BT-06.03.07 Uninstaller: remove the on-demand AI engine (several GB) on a real uninstall, not on an update.
; Projects, the licence and settings are kept (Preserve User Projects).
!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$LOCALAPPDATA\BIOTENSOR Vision Forge\ai-engine"
  ${endIf}
!macroend

; BT-06.02.21 Safe update. electron-builder normally runs the old version's uninstaller first, which deletes
; every file, and only then unpacks the new version: an update killed in between (power cut, crash) left no
; program at all. On an update (--updated) into an existing install we skip that uninstaller and write the
; new files over the old ones, so the old program stays until it is replaced. The uninstall entry is written
; again at the end of the install. Files the old version shipped but this one does not are removed only
; after everything else is in place (scripts/prune-install.py, using resources\install-files.txt).
!macro customInit
  ${if} ${isUpdated}
  ${andIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    InitPluginsDir
    ${if} ${FileExists} "$INSTDIR\resources\install-files.txt"
      CopyFiles /SILENT "$INSTDIR\resources\install-files.txt" "$PLUGINSDIR\old-install-files.txt"
    ${endIf}
    ; uninstallOldVersion returns early when there is no UninstallString
    DeleteRegValue SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString
    !ifdef UNINSTALL_REGISTRY_KEY_2
      DeleteRegValue SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
    !endif
  ${endIf}
!macroend

!macro customInstall
  ${if} ${FileExists} "$PLUGINSDIR\old-install-files.txt"
    nsExec::Exec '"$INSTDIR\resources\python\python.exe" -I "$INSTDIR\resources\prune-install.py" "$PLUGINSDIR\old-install-files.txt" "$INSTDIR"'
    Pop $0
  ${endIf}
!macroend
