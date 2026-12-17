@echo off
cd /d "%~dp0"
if not exist "dist\main.cjs" call npm run build
if not exist "node_modules\electron\dist\electron.exe" goto missing
start "" "node_modules\electron\dist\electron.exe" .
exit /b
:missing
echo Run npm ci and npm run setup first.
pause
