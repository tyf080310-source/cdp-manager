@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
node "%~dp0show-config.mjs"
pause
endlocal
