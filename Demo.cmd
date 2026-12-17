@echo off
cd /d "%~dp0"
if not exist "dist\main.cjs" call npm run build
start "" "node_modules\electron\dist\electron.exe" . --demo
