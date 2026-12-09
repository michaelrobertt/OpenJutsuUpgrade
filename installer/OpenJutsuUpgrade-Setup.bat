@echo off
rem OpenJutsuUpgrade one-file setup. Downloads this release's source and runs installer\install.ps1, which fetches
rem Python, Node.js, ComfyUI, the custom nodes and the models (about 45 GB) into one folder. Nothing else is needed.
rem Usage: OpenJutsuUpgrade-Setup.bat [install folder]     (default C:\OpenJutsuUpgrade)
setlocal
title OpenJutsuUpgrade setup
set "REPO=__REPO__"
set "TAG=__TAG__"
set "ROOT=%SystemDrive%\OpenJutsuUpgrade"
if not "%~1"=="" set "ROOT=%~f1"

echo.
echo  OpenJutsuUpgrade %TAG%
echo  Installs into: %ROOT%
echo  Downloads about 45 GB (resumable: run this again if it stops). Needs an NVIDIA GPU with 12 GB+.
echo.
pause

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue';" ^
  "$r=$env:ROOT; $d=Join-Path $r 'downloads'; New-Item -ItemType Directory -Force $d | Out-Null;" ^
  "$z=Join-Path $d ('source-' + $env:TAG + '.zip');" ^
  "& (Join-Path $env:SystemRoot 'System32\curl.exe') -fL --retry 5 -# -o $z ('https://github.com/' + $env:REPO + '/archive/refs/tags/' + $env:TAG + '.zip'); if ($LASTEXITCODE) { throw 'Could not download the release source.' }" ^
  "$t=Join-Path $d 'source'; Remove-Item -Recurse -Force $t -ErrorAction SilentlyContinue; New-Item -ItemType Directory $t | Out-Null;" ^
  "& (Join-Path $env:SystemRoot 'System32\tar.exe') -xf $z -C $t; if ($LASTEXITCODE) { throw 'Could not unpack the release source.' }" ^
  "$s=(Get-ChildItem $t -Directory | Select-Object -First 1).FullName;" ^
  "& robocopy.exe $s (Join-Path $r 'app') /E /NFL /NDL /NJH /NJS /NP | Out-Null; if ($LASTEXITCODE -ge 8) { throw 'Could not copy the app.' }" ^
  "Remove-Item -Recurse -Force $t"
if errorlevel 1 goto :fail

powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\app\installer\install.ps1" -Root "%ROOT%"
if errorlevel 1 goto :fail
echo.
choice /m "Start OpenJutsuUpgrade now"
if errorlevel 2 exit /b 0
call "%ROOT%\Start OpenJutsuUpgrade.bat"
exit /b 0

:fail
echo.
echo Setup stopped. Run it again to continue where it left off; the log is in %ROOT%\install.log
pause
exit /b 1
