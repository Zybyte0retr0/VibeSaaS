@echo off
setlocal
where node >nul 2>&1 || (
  echo TalkByte: instale Node.js 24 ou posterior com npm. 1>&2
  exit /b 1
)
node "%~dp0scripts\release\launch.mjs" %*
exit /b %ERRORLEVEL%
