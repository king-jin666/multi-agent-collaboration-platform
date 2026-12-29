@echo off
REM CreateTask local HTTP+SSE bridge server (mode 1)
cd /d "%~dp0"
title CreateTask Bridge Server (127.0.0.1:8765)
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found in PATH. Please install Node.js first.
  pause
  exit /b 1
)
echo Starting CreateTask local bridge server on http://127.0.0.1:8765 ...
echo Keep this window open while using the wizard. Close it to stop the server.
node bridge_server.js
pause


