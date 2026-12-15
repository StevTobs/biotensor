; BT-06.03.07 Uninstaller: remove the on-demand AI engine (several GB) on a real uninstall, not on an update.
; Projects, the licence and settings are kept (Preserve User Projects).
!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$LOCALAPPDATA\BIOTENSOR Vision Forge\ai-engine"
  ${endIf}
!macroend
