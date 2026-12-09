@echo off
rem Installs OpenJutsuUpgrade from this source folder (a clone or the release source zip).
rem Usage: "Install from this folder.bat" [install folder] [more install.ps1 options]
setlocal
set "ROOT=%SystemDrive%\OpenJutsuUpgrade"
if not "%~1"=="" set "ROOT=%~f1"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -Root "%ROOT%" %2 %3 %4 %5 %6
if errorlevel 1 (
    pause
    exit /b 1
)
pause
