@echo off
title PieDrops Dashboard
cd /d "%~dp0"
set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if exist "%EDGE%" (
  start "" "%EDGE%" --app=http://127.0.0.1:47821 --user-data-dir="%LOCALAPPDATA%\PieDrops\profiles\_dashboard" --window-size=1180,780
) else (
  start "" http://127.0.0.1:47821
)
