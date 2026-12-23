Unicode true
RequestExecutionLevel user
ManifestDPIAware true
ManifestSupportedOS all
SetCompressor /SOLID lzma
!include "MUI2.nsh"
!ifndef VERSION
  !define VERSION "1.12.10"
!endif
!ifndef OUTPUT
  !error "OUTPUT is required"
!endif
Name "AlphaDrop"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\AlphaDrop"
InstallDirRegKey HKCU "Software\AlphaDrop\Installer" "InstallDir"
BrandingText "AlphaDrop"
!define MUI_ICON "..\src-tauri\icons\icon.ico"
!define MUI_UNICON "..\src-tauri\icons\icon.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "$(ADWelcome)"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"
!include "common.nsh"
LangString ADWelcome ${LANG_ENGLISH} "AlphaDrop imports photos and videos by capture date and verifies each copy.$\r$\n$\r$\nSetup installs for the current user. No administrator rights are needed. Uninstalling keeps your presets, history and library.$\r$\n$\r$\nThis build is unsigned. Microsoft WebView2 Evergreen Runtime is required."
LangString ADWelcome ${LANG_SIMPCHINESE} "AlphaDrop 为 Sony Alpha 存储卡提供按拍摄日期导入与落盘校验。$\r$\n$\r$\n本安装器只为当前用户安装，不需要管理员权限。卸载时会保留预设、历史和图库。$\r$\n$\r$\n程序未提供代码签名。需要 Microsoft WebView2 Evergreen Runtime（Windows 11 通常已包含）。"
LangString un.ADBusy ${LANG_ENGLISH} "Close AlphaDrop, then run the uninstaller again. Presets, import history and your library will be kept."
LangString un.ADBusy ${LANG_SIMPCHINESE} "无法删除运行中的程序文件。请先关闭 AlphaDrop，然后重新运行卸载程序。预设、历史和图库均保留。"
LangString ADLocal ${LANG_ENGLISH} "AlphaDrop Local Mode"
LangString ADLocal ${LANG_SIMPCHINESE} "AlphaDrop 本地测试"
LangString ADUninstall ${LANG_ENGLISH} "Uninstall AlphaDrop"
LangString ADUninstall ${LANG_SIMPCHINESE} "卸载 AlphaDrop"

Function .onInit
  SetShellVarContext current
  Call CheckPlatformAndRuntime
FunctionEnd
Section "AlphaDrop" SEC_MAIN
  SetOutPath "$INSTDIR"
  !include "${PAYLOAD_INCLUDE}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateDirectory "$SMPROGRAMS\AlphaDrop"
  CreateShortcut "$SMPROGRAMS\AlphaDrop\AlphaDrop.lnk" "$INSTDIR\alphadrop.exe"
  CreateShortcut "$SMPROGRAMS\AlphaDrop\$(ADLocal).lnk" "$INSTDIR\alphadrop.exe" "--local-only"
  CreateShortcut "$SMPROGRAMS\AlphaDrop\$(ADUninstall).lnk" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\AlphaDrop\Installer" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AlphaDrop" "DisplayName" "AlphaDrop"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AlphaDrop" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AlphaDrop" "Publisher" "AlphaDrop"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AlphaDrop" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AlphaDrop" "QuietUninstallString" '$\"$INSTDIR\Uninstall.exe$\" /S'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AlphaDrop" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AlphaDrop" "DisplayIcon" "$INSTDIR\alphadrop.exe"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AlphaDrop" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AlphaDrop" "NoRepair" 1
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  SetRegView 64
  ; Explicit packaged filenames only. Never recursively delete installation folders:
  ; user-selected locations can contain unrelated files or a photo library.
  ClearErrors
  !include "${REMOVE_INCLUDE}"
  IfErrors uninstall_busy
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\AlphaDrop\AlphaDrop.lnk"
  Delete "$SMPROGRAMS\AlphaDrop\AlphaDrop 本地测试.lnk"
  Delete "$SMPROGRAMS\AlphaDrop\卸载 AlphaDrop.lnk"
  Delete "$SMPROGRAMS\AlphaDrop\AlphaDrop Local Mode.lnk"
  Delete "$SMPROGRAMS\AlphaDrop\Uninstall AlphaDrop.lnk"
  RMDir "$SMPROGRAMS\AlphaDrop"
  DeleteRegKey HKCU "Software\AlphaDrop\Installer"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AlphaDrop"
  ; No APPDATA/LOCALAPPDATA settings or target media paths are removed.
  Goto uninstall_done
  uninstall_busy:
    MessageBox MB_ICONEXCLAMATION "$(un.ADBusy)"
    Abort
  uninstall_done:
SectionEnd
