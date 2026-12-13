@echo off
cd /d "%~dp0"
if not exist "node_modules\@coderline\alphatab\dist\alphaTab.min.js" (
  call npm.cmd ci --ignore-scripts --no-audit --no-fund
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
start "RiffRoom LAN - close this window to end rehearsals" /min node server.mjs --lan
timeout /t 1 /nobreak >nul
start "" http://127.0.0.1:18377/
