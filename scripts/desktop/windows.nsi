Unicode true
Name "TalkByte 0.1.0 Preview 4"
OutFile "..\..\packages\TalkByte-0.1.0-preview.4-win-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\TalkByte Preview 4"
RequestExecutionLevel user
SetCompressor lzma
Page instfiles
Section
  SetOutPath "$INSTDIR"
  File /r "..\..\bundle\*"
  CreateShortcut "$SMPROGRAMS\TalkByte Preview 4.lnk" "$INSTDIR\TalkByte.exe"
SectionEnd
