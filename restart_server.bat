@echo off
setlocal
cd /d "%~dp0"
title CreateTask Bridge Restart

echo Checking and upgrading the CreateTask bridge to the latest version...
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found in PATH. Please install Node.js first.
  pause
  exit /b 1
)

node "%~dp0bridge_upgrade.js"
if errorlevel 1 (
  echo [ERROR] Bridge upgrade failed. See bridge_upgrade.log for details.
  pause
  exit /b 1
)

echo [OK] CreateTask bridge is running the latest version.
pause
