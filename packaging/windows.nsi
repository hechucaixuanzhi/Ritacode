Unicode true
!include "MUI2.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Ritacode"
!define APP "Ritacode"
Name "Ritacode"
OutFile "..\release\Ritacode-Setup-${VERSION}-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\Ritacode"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 32
Icon "..\dist\icon.ico"
UninstallIcon "..\dist\icon.ico"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Ritacode"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "Ritacode Windows x64 Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Copyright 2026 hechucaixuanzhi"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\Ritacode.exe"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"
Function .onInit
  ${IfNot} ${RunningX64}
    Abort
  ${EndIf}
  SetShellVarContext current
  SetRegView 64
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  ${If} $0 != ""
  ${AndIf} $0 != $INSTDIR
    MessageBox MB_ICONSTOP "Ritacode is installed in $0. Uninstall that copy before changing folders." /SD IDOK
    Abort
  ${EndIf}
  IfFileExists "$INSTDIR\*.*" 0 done
  IfFileExists "$INSTDIR\Uninstall.exe" 0 refuse
  StrCmp $0 "$INSTDIR" 0 refuse
  ClearErrors
  FileOpen $1 "$INSTDIR\Ritacode.exe" a
  IfErrors refuse
  FileClose $1
  Goto done
  refuse:
    MessageBox MB_ICONSTOP "请先从托盘退出 Ritacode，并确认安装目录未被其他程序占用。" /SD IDOK
    Abort
  done:
FunctionEnd
Section
  SetOutPath "$INSTDIR"
  File /r "..\release\Ritacode\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateDirectory "$SMPROGRAMS\Ritacode"
  CreateShortcut "$SMPROGRAMS\Ritacode\Ritacode.lnk" "$INSTDIR\Ritacode.exe"
  CreateShortcut "$SMPROGRAMS\Ritacode\Ritacode Demo.lnk" "$INSTDIR\Ritacode.exe" "--demo --simple"
  IfFileExists "$DESKTOP\Ritacode.lnk" skip
    CreateShortcut "$DESKTOP\Ritacode.lnk" "$INSTDIR\Ritacode.exe"
    WriteRegDWORD HKCU "${KEY}" "DesktopShortcut" 1
  skip:
  WriteRegStr HKCU "${KEY}" "DisplayName" "Ritacode"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Ritacode.exe"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
SectionEnd
Section "Uninstall"
  SetRegView 64
  SetShellVarContext current
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  StrCmp $0 "$INSTDIR" +2
  Abort
  ClearErrors
  Delete "$INSTDIR\Ritacode.exe"
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "请先从托盘退出 Ritacode。" /SD IDOK
    Abort
  ${EndIf}
  ReadRegDWORD $0 HKCU "${KEY}" "DesktopShortcut"
  ${If} $0 == 1
    Delete "$DESKTOP\Ritacode.lnk"
  ${EndIf}
  Delete "$SMPROGRAMS\Ritacode\Ritacode.lnk"
  Delete "$SMPROGRAMS\Ritacode\Ritacode Demo.lnk"
  RMDir "$SMPROGRAMS\Ritacode"
  !include "..\release\files.nsh"
  DeleteRegKey HKCU "${KEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
