@echo off
setlocal
cd /d "%~dp0"
if errorlevel 1 exit /b 1
where node >nul 2>nul
if errorlevel 1 goto missing_node
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)"
if errorlevel 1 goto missing_node

node "bridge\index.mjs" --open --source zigsim %*
set "receiver_exit=%errorlevel%"
echo.
if not "%receiver_exit%"=="0" echo The receiver could not start. Check the message above and README.txt.
echo Receiver stopped. You can close this window.
pause
exit /b %receiver_exit%

:missing_node
echo.
echo IMU Connect needs Node.js 20 or newer.
echo Install it from https://nodejs.org/en/download, then reopen this launcher.
echo.
pause
exit /b 1
