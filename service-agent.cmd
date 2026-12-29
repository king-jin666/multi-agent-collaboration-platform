@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0service-agent.ps1" %*
set "SERVICE_AGENT_EXIT=%ERRORLEVEL%"
if not "%SERVICE_AGENT_EXIT%"=="0" pause
exit /b %SERVICE_AGENT_EXIT%
