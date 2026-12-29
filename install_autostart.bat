@echo off
setlocal
set DIR=%~dp0
set RUNKEY=HKCU\Software\Microsoft\Windows\CurrentVersion\Run
set PROTOKEY=HKCU\Software\Classes\createtask\shell\open\command

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found in PATH. Please install Node.js first.
  pause
  exit /b 1
)
for /f "delims=" %%i in ('where node') do set NODE=%%i

rem 1) Boot autostart: run the hidden VBS launcher in "daemon" mode (no console window)
reg add "%RUNKEY%" /v CreateTaskBridgeDaemon /t REG_SZ /d "wscript.exe \"%DIR%start_hidden.vbs\" daemon" /f >nul

rem 2) Register createtask://start so the wizard can pull the service up by itself
reg add "%PROTOKEY%" /ve /t REG_SZ /d "wscript.exe \"%DIR%start_hidden.vbs\"" /f >nul
reg add "HKCU\Software\Classes\createtask" /ve /t REG_SZ /d "URL:CreateTask Bridge" /f >nul
reg add "HKCU\Software\Classes\createtask" /v "URL Protocol" /t REG_SZ /d "" /f >nul

rem 3) Start the daemon right now, hidden (single instance is enforced by daemon.pid)
wscript.exe "%DIR%start_hidden.vbs" daemon

echo [OK] Autostart registered: CreateTaskBridgeDaemon (boot, hidden)
echo [OK] Protocol registered: createtask://start
echo [OK] Daemon started in background (v2 health-check keeper).
echo      It restarts bridge_server.js when the port is down, hung, or stale.
echo      The wizard now connects by itself; no bat needs to be double-clicked again.
pause
