@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
node "%~dp0self-check.mjs"
set "RESULT=%ERRORLEVEL%"
if not defined CDPM_NO_PAUSE pause
exit /b %RESULT%
