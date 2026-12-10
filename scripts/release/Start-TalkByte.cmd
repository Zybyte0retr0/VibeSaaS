@echo off
setlocal
cd /d "%~dp0" || exit /b 1
node dist\apps\web\src\main.js
exit /b %ERRORLEVEL%
