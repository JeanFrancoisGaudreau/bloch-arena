@echo off
setlocal
set "NODE_DIR=%~dp0..\.tools\node-v22.14.0-win-x64"
if exist "%NODE_DIR%\node.exe" set "PATH=%NODE_DIR%;%PATH%"
cd /d "%~dp0"
echo Starting MRI Console Simulator (dev server)...
npm run dev -- --open
