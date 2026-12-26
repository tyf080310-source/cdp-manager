@echo off
setlocal
pushd "%~dp0" || exit /b 1
node.exe setup.mjs --install
set "check_result=%errorlevel%"
popd
if not "%check_result%"=="0" echo Check the report in the same folder.
if "%check_result%"=="0" echo Done. Open a new local thread and select Chrome Live CDP.
pause
exit /b %check_result%