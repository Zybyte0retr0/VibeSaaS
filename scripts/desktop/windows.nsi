Unicode true
Name "TalkByte 0.1.0 Preview 2"
OutFile "..\..\packages\TalkByte-0.1.0-preview.2-win-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\TalkByte Preview 2"
RequestExecutionLevel user
SetCompressor lzma
Page instfiles
Section
  SetOutPath "$INSTDIR"
  File /r "..\..\bundle\*"
  CreateShortcut "$SMPROGRAMS\TalkByte Preview 2.lnk" "$INSTDIR\TalkByte.exe"
SectionEnd
