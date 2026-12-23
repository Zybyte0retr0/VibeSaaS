Unicode true
; makensis no Linux não trata a barra invertida como separador nos caminhos de compilação.
!ifdef NSIS_WIN32_MAKENSIS
  !define SEP "\"
!else
  !define SEP "/"
!endif
; Versão: scripts/desktop/release.json, gravada por uninstall-list.mjs.
!include "..${SEP}..${SEP}packages${SEP}version.nsh"
!define AppName "TalkByte Preview ${Preview}"
!define UninstallKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\TalkBytePreview${Preview}"
Name "TalkByte ${BaseVersion} Preview ${Preview}"
OutFile "..${SEP}..${SEP}packages${SEP}TalkByte-${Version}-win-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\${AppName}"
RequestExecutionLevel user
SetCompressor lzma
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles
Function .onInit
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${AppName}"
  IfFileExists "$INSTDIR\TalkByte.exe" 0 done
  MessageBox MB_OK|MB_ICONSTOP "Esta versão já está instalada. Feche o TalkByte e remova esta versão em Aplicativos antes de reinstalar. O perfil será preservado."
  Abort
  done:
FunctionEnd
Section
  SetOutPath "$INSTDIR"
  File /r "..${SEP}..${SEP}bundle${SEP}*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${AppName}.lnk" "$INSTDIR\TalkByte.exe"
  WriteRegStr HKCU "${UninstallKey}" "DisplayName" "${AppName}"
  WriteRegStr HKCU "${UninstallKey}" "DisplayVersion" "${Version}"
  WriteRegStr HKCU "${UninstallKey}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UninstallKey}" "NoModify" 1
  WriteRegDWORD HKCU "${UninstallKey}" "NoRepair" 1
SectionEnd
Section "Uninstall"
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${AppName}"
  IfFileExists "$INSTDIR\TalkByte.exe" 0 removeFiles
  ClearErrors
  Delete "$INSTDIR\TalkByte.exe"
  IfErrors 0 removeFiles
  MessageBox MB_OK|MB_ICONSTOP "Feche o TalkByte e tente novamente."
  Abort
  removeFiles:
  !include "..${SEP}..${SEP}packages${SEP}remove.nsh"
  Delete "$SMPROGRAMS\${AppName}.lnk"
  DeleteRegKey HKCU "${UninstallKey}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
