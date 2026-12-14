@echo off
cd /d "%~dp0"
set RIFFROOM_PORT=18482
start "RiffRoom QA" /min node frontend.mjs --preview-fnos
timeout /t 2 /nobreak >nul
start "" http://127.0.0.1:18482/
