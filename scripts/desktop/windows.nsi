Unicode true
!define AppName "TalkByte Preview 10"
!define UninstallKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\TalkBytePreview10"
Name "TalkByte 0.1.0 Preview 10"
OutFile "..\..\packages\TalkByte-0.1.0-preview.10-win-x64.exe"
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
  File /r "..\..\bundle\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${AppName}.lnk" "$INSTDIR\TalkByte.exe"
  WriteRegStr HKCU "${UninstallKey}" "DisplayName" "${AppName}"
  WriteRegStr HKCU "${UninstallKey}" "DisplayVersion" "0.1.0-preview.10"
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
  !include "..\..\packages\remove.nsh"
  Delete "$SMPROGRAMS\${AppName}.lnk"
  DeleteRegKey HKCU "${UninstallKey}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
