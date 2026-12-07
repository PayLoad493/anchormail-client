; Close AnchorMail without leaving nsExec return values on the NSIS stack.
; Stack pollution here breaks the old-uninstaller result handling and causes
; electron-builder's repeated "cannot be closed" Retry/Cancel dialog.

!macro customCheckAppRunning
  DetailPrint "Stopping any running AnchorMail instance..."
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /T /IM AnchorMail.exe'
  Pop $0
  Sleep 500
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "Get-Process -Name AnchorMail -ErrorAction SilentlyContinue | Stop-Process -Force"'
  Pop $0
  Sleep 500
!macroend

!macro customUnInstall
  ; customCheckAppRunning already runs from un.onInit.
!macroend

; Releases through 1.2.34 shipped an uninstaller whose process-kill macro left
; values on the NSIS stack. If that legacy uninstaller reports failure, remove
; its now-unlocked install directory and let the new installer repair it.
!macro customInit
  ${if} ${isUpdated}
    SetSilent silent
  ${endif}
!macroend

!macro customUnInstallCheck
  ${if} $R0 != 0
    DetailPrint "Repairing the previous AnchorMail installation..."
    !insertmacro customCheckAppRunning
    SetOutPath "$TEMP"
    RMDir /r "$INSTDIR"
    ClearErrors
  ${endif}
!macroend

!macro customUnInstallCheckCurrentUser
  !insertmacro customUnInstallCheck
!macroend
