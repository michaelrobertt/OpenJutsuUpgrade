@echo off
rem Starts ComfyUI, comfy-api-proxy and the OpenJutsuUpgrade app from this folder, then opens the browser.
rem Everything runs from the portable tools next to this file, so the folder can be moved or copied to another PC.
setlocal
title OpenJutsuUpgrade
cd /d "%~dp0"
set "ROOT=%~dp0"
set "PY=%ROOT%tools\python\python.exe"
set "PATH=%ROOT%tools\node;%ROOT%tools\python;%ROOT%tools\python\Scripts;%ROOT%tools\ffmpeg;%PATH%"
set NEXT_TELEMETRY_DISABLED=1
rem The proxy streams outputs; sendfile breaks that on Windows.
set AIOHTTP_NOSENDFILE=1
set PYTHONUTF8=1

if not exist "%PY%" (
    echo The portable Python is missing. Run the installer again.
    pause
    exit /b 1
)

curl -s -o nul -m 3 http://127.0.0.1:8188/queue
if errorlevel 1 (
    echo Starting ComfyUI...
    start "OpenJutsuUpgrade - ComfyUI" /d "%ROOT%ComfyUI" "%PY%" -s main.py --listen 127.0.0.1 --port 8188 --disable-auto-launch
)
:comfy
curl -s -o nul -m 3 http://127.0.0.1:8188/queue
if errorlevel 1 (
    timeout /t 3 /nobreak >nul
    goto :comfy
)

curl -s -o nul -m 3 http://127.0.0.1:8189/
if errorlevel 1 start "OpenJutsuUpgrade - proxy" /d "%ROOT%app" "%PY%" -s -c "import sys; from comfy_api_proxy.cli import main; sys.argv[0] = 'comfy-api-proxy'; sys.exit(main())" run --max-upload-mb 500

curl -s -o nul -m 3 http://127.0.0.1:3000/
if errorlevel 1 start "OpenJutsuUpgrade - app" /d "%ROOT%app" "%ROOT%tools\node\node.exe" node_modules\next\dist\bin\next start --hostname 127.0.0.1 --port 3000

echo Starting OpenJutsuUpgrade...
:app
timeout /t 2 /nobreak >nul
curl -s -o nul -m 30 http://127.0.0.1:3000/
if errorlevel 1 goto :app
start "" http://127.0.0.1:3000
echo OpenJutsuUpgrade is running at http://127.0.0.1:3000
echo To stop it, close the three "OpenJutsuUpgrade" windows.
timeout /t 5 >nul
exit /b 0
