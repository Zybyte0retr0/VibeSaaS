Unicode true
Name "TalkByte 0.1.0 Preview 3"
OutFile "..\..\packages\TalkByte-0.1.0-preview.3-win-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\TalkByte Preview 3"
RequestExecutionLevel user
SetCompressor lzma
Page instfiles
Section
  SetOutPath "$INSTDIR"
  File /r "..\..\bundle\*"
  CreateShortcut "$SMPROGRAMS\TalkByte Preview 3.lnk" "$INSTDIR\TalkByte.exe"
SectionEnd
