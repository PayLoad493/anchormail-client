Unicode true
Name "AnchorMail"
Caption "Setup"
!ifndef OUTPUT_FILE
  !define OUTPUT_FILE "..\release\nsis-web\AnchorMail-Bootstrapper.exe"
!endif
OutFile "${OUTPUT_FILE}"
Icon "..\icon.ico"
RequestExecutionLevel user
ManifestDPIAware true
BrandingText " "
InstallButtonText ""
ShowInstDetails nevershow

!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "WinMessages.nsh"

!ifndef RELEASE_VERSION
  !define RELEASE_VERSION "latest"
!endif
!define INSTALLER_URL "https://anchormail.top/downloads/AnchorMail-Latest-Installer.exe?v=${RELEASE_VERSION}"

Var Dialog
Var StatusLabel
Var InstallButton
Var UninstallButton

Page custom SetupPage

Function .onInit
  SetShellVarContext current
FunctionEnd

Function SetupPage
  nsDialogs::Create 1018
  Pop $Dialog
  ${If} $Dialog == error
    Abort
  ${EndIf}

  ; Hide standard NSIS bottom buttons (Next/Install = 1, Cancel = 2, Back = 3) and line divider (1038)
  ; Note: Control 2 (IDCANCEL) MUST remain enabled so the title bar [X] button functions correctly!
  GetDlgItem $0 $HWNDPARENT 1
  ShowWindow $0 ${SW_HIDE}

  GetDlgItem $0 $HWNDPARENT 2
  ShowWindow $0 ${SW_HIDE}

  GetDlgItem $0 $HWNDPARENT 3
  ShowWindow $0 ${SW_HIDE}

  GetDlgItem $0 $HWNDPARENT 1038
  ShowWindow $0 ${SW_HIDE}

  ${NSD_CreateLabel} 0 4u 100% 18u "AnchorMail"
  Pop $0
  CreateFont $1 "Segoe UI" 14 700
  SendMessage $0 ${WM_SETFONT} $1 1

  ${NSD_CreateLabel} 0 24u 100% 22u "Install the latest release from anchormail.top, or uninstall from this system."
  Pop $0

  ${NSD_CreateButton} 0 52u 48% 28u "Install / Update"
  Pop $InstallButton
  ${NSD_OnClick} $InstallButton InstallLatest

  ${NSD_CreateButton} 52% 52u 48% 28u "Uninstall"
  Pop $UninstallButton
  ${NSD_OnClick} $UninstallButton UninstallAnchorMail

  ${NSD_CreateLabel} 0 86u 100% 28u "Ready."
  Pop $StatusLabel

  nsDialogs::Show
FunctionEnd

Function SetBusy
  EnableWindow $InstallButton 0
  EnableWindow $UninstallButton 0
FunctionEnd

Function SetReady
  EnableWindow $InstallButton 1
  EnableWindow $UninstallButton 1
FunctionEnd

Function InstallLatest
  Call SetBusy
  ${NSD_SetText} $StatusLabel "Downloading the latest AnchorMail installer..."
  Delete "$TEMP\AnchorMail-Latest-Installer.exe"
  NSISdl::download /TIMEOUT=60000 "${INSTALLER_URL}" "$TEMP\AnchorMail-Latest-Installer.exe"
  Pop $0

  ${If} $0 != "success"
    ${NSD_SetText} $StatusLabel "Download failed: $0"
    MessageBox MB_ICONSTOP|MB_OK "AnchorMail could not be downloaded.$\r$\n$\r$\n$0"
    Call SetReady
    Return
  ${EndIf}

  ${NSD_SetText} $StatusLabel "Running the AnchorMail installer..."
  ExecWait '"$TEMP\AnchorMail-Latest-Installer.exe" /S --force-run' $1
  Delete "$TEMP\AnchorMail-Latest-Installer.exe"

  ${If} $1 == 0
    ${NSD_SetText} $StatusLabel "AnchorMail installation completed."
  ${Else}
    ${NSD_SetText} $StatusLabel "Installer closed with code $1."
  ${EndIf}
  Call SetReady
FunctionEnd

Function UninstallAnchorMail
  StrCpy $0 "$LOCALAPPDATA\Programs\anchor-mail\Uninstall AnchorMail.exe"
  ${IfNot} ${FileExists} "$0"
    StrCpy $0 "$LOCALAPPDATA\Programs\AnchorMail\Uninstall AnchorMail.exe"
  ${EndIf}

  ${IfNot} ${FileExists} "$0"
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.anchormail.app" "UninstallString"
    ${If} $0 != ""
      StrCpy $1 $0 1
      ${If} $1 == '$\"'
        StrCpy $0 $0 -1 1
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ${If} $0 == ""
    ${NSD_SetText} $StatusLabel "AnchorMail is not installed for this Windows account."
    MessageBox MB_ICONINFORMATION|MB_OK "AnchorMail is not currently installed."
    Return
  ${EndIf}

  ${IfNot} ${FileExists} "$0"
    ${NSD_SetText} $StatusLabel "The AnchorMail uninstaller could not be found."
    MessageBox MB_ICONSTOP|MB_OK "The AnchorMail uninstaller could not be found.$\r$\n$\r$\n$0"
    Return
  ${EndIf}

  MessageBox MB_ICONQUESTION|MB_YESNO|MB_DEFBUTTON2 "Uninstall AnchorMail from this Windows account?$\r$\n$\r$\nYour AnchorMail account and server mail will not be deleted." IDYES +2
  Return

  Call SetBusy
  ${NSD_SetText} $StatusLabel "Running the AnchorMail uninstaller..."
  ExecWait '"$0"' $1
  ${If} $1 == 0
    ${NSD_SetText} $StatusLabel "AnchorMail was uninstalled."
  ${Else}
    ${NSD_SetText} $StatusLabel "Uninstaller closed with code $1."
  ${EndIf}
  Call SetReady
FunctionEnd

Section
SectionEnd
