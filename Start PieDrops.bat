@echo off
title PieDrops
cd /d "%~dp0"
set "NODE_EXE=%~dp0runtime\node.exe"
if not exist "%NODE_EXE%" (
  for /f "delims=" %%I in ('where node 2^>nul') do (
    set "NODE_EXE=%%I"
    goto :found_node
  )
)
:found_node
if not exist "%NODE_EXE%" (
  echo Node.js 22+ is required to run PieDrops.
  echo Download it from https://nodejs.org/
  pause
  exit /b 1
)
"%NODE_EXE%" src/index.js %*
if errorlevel 1 (
  echo.
  echo PieDrops exited with an error.
  pause
)
