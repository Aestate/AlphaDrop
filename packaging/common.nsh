!include "LogicLib.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "FileFunc.nsh"
!define WEBVIEW_KEY "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define WEBVIEW_URL "https://developer.microsoft.com/microsoft-edge/webview2/#download-section"

LangString ADX64 ${LANG_ENGLISH} "This build of AlphaDrop requires 64-bit Windows 10 or 11."
LangString ADX64 ${LANG_SIMPCHINESE} "AlphaDrop 此发行版需要 64 位 Windows 10/11。"
LangString ADWin ${LANG_ENGLISH} "AlphaDrop requires Windows 10 or 11."
LangString ADWin ${LANG_SIMPCHINESE} "AlphaDrop 需要 Windows 10 或 Windows 11。"
!ifndef TEST_FIXTURE
LangString ADRuntime ${LANG_ENGLISH} "Microsoft Edge WebView2 Evergreen Runtime was not found. AlphaDrop does not download or install it automatically.$\r$\n$\r$\nOpen the official Microsoft download page? Restart AlphaDrop after installing the runtime."
LangString ADRuntime ${LANG_SIMPCHINESE} "没有检测到 Microsoft Edge WebView2 Evergreen Runtime。Windows 11 通常已包含此组件，但它仍可能被精简或移除。$\r$\n$\r$\nAlphaDrop 不会自动下载或安装组件。是否打开微软官方下载页面？安装运行时后请重新启动本程序。"
!endif
Function CheckPlatformAndRuntime
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "$(ADX64)"
    SetErrorLevel 125
    Quit
  ${EndIf}
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP "$(ADWin)"
    SetErrorLevel 125
    Quit
  ${EndIf}
!ifndef TEST_FIXTURE
  SetRegView 32
  ReadRegStr $0 HKLM "${WEBVIEW_KEY}" "pv"
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    ReadRegStr $0 HKCU "${WEBVIEW_KEY}" "pv"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    SetRegView 64
    ReadRegStr $0 HKLM "${WEBVIEW_KEY}" "pv"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    ReadRegStr $0 HKCU "${WEBVIEW_KEY}" "pv"
  ${EndIf}
  SetRegView 64
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
!ifndef PORTABLE
    IfSilent missing_runtime
!endif
    MessageBox MB_YESNO|MB_ICONINFORMATION "$(ADRuntime)" IDNO missing_runtime
    ExecShell "open" "${WEBVIEW_URL}"
    missing_runtime:
    SetErrorLevel 125
    Quit
  ${EndIf}
!endif
  SetRegView 64
FunctionEnd
