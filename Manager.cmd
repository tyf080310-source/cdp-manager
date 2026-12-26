@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
node "%~dp0manager.mjs" --connect
if errorlevel 1 pause
endlocal
