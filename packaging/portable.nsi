Unicode true
RequestExecutionLevel user
ManifestDPIAware true
ManifestSupportedOS all
SetCompressor /SOLID lzma
SilentInstall silent
AutoCloseWindow true
!define PORTABLE
LoadLanguageFile "${NSISDIR}\Contrib\Language files\English.nlf"
LoadLanguageFile "${NSISDIR}\Contrib\Language files\SimpChinese.nlf"
!include "common.nsh"
LangString ADLong ${LANG_ENGLISH} "The command line is too long. Try shorter paths or use the installed version."
LangString ADLong ${LANG_SIMPCHINESE} "启动参数过长，未启动 AlphaDrop。请将程序和模拟目录移动到较短路径后重试，或使用已安装版本。"
LangString ADPrivate ${LANG_ENGLISH} "Cannot create a private temporary folder. AlphaDrop will not start."
LangString ADPrivate ${LANG_SIMPCHINESE} "无法创建当前用户专用的临时运行目录，已停止启动。"
LangString ADLaunch ${LANG_ENGLISH} "Cannot start AlphaDrop. Check Windows compatibility, WebView2 and any security alerts."
LangString ADLaunch ${LANG_SIMPCHINESE} "无法启动 AlphaDrop。请检查系统兼容性、WebView2 Runtime 或安全软件提示。"

Icon "..\src-tauri\icons\icon.ico"
Name "AlphaDrop Portable"
OutFile "${OUTPUT}"
Function .onInit
  Call CheckPlatformAndRuntime
  ; NSIS has a finite string buffer. Reject oversized command lines instead of
  ; silently truncating a local-only flag or one of the selected source paths.
  System::Call 'kernel32::GetCommandLineW() p .r3'
  System::Call 'kernel32::lstrlenW(p r3) i .r4'
  IntOp $R4 ${NSIS_MAX_STRLEN} - 32
  IntCmp $4 $R4 argument_too_long arguments_ok argument_too_long
  argument_too_long:
    MessageBox MB_ICONSTOP "$(ADLong)"
    SetErrorLevel 126
    Quit
  arguments_ok:
FunctionEnd
Section
  ; NSIS creates a unique per-process user TEMP directory and removes it on exit.
  ; Keep DLL search adjacent to the actual executable, not the launch directory.
  InitPluginsDir
  ; Restrict the extracted payload to the directory owner and LocalSystem.
  ; Fail closed if Windows cannot apply the protected DACL.
  System::Call 'advapi32::ConvertStringSecurityDescriptorToSecurityDescriptorW(w "D:P(A;;FA;;;OW)(A;;FA;;;SY)", i 1, *p .r2, p 0) i .r0'
  StrCmp $0 0 private_failed
  System::Call 'advapi32::SetFileSecurityW(w "$PLUGINSDIR", i 0x80000004, p r2) i .r0'
  System::Call 'kernel32::LocalFree(p r2)'
  StrCmp $0 0 private_failed
  SetOutPath "$PLUGINSDIR\AlphaDrop"
  !include "${PAYLOAD_INCLUDE}"
  ${GetParameters} $R0
  ClearErrors
  ExecWait '$\"$PLUGINSDIR\AlphaDrop\alphadrop.exe$\" $R0' $R1
  IfErrors launch_failed
  SetErrorLevel $R1
  Goto done
  private_failed:
    MessageBox MB_ICONSTOP "$(ADPrivate)"
    SetErrorLevel 126
    Goto done
  launch_failed:
    MessageBox MB_ICONSTOP "$(ADLaunch)"
    SetErrorLevel 126
  done:
  ; ExecWait returned: only now may embedded executable/DLL files be removed.
  SetOutPath "$TEMP"
SectionEnd
