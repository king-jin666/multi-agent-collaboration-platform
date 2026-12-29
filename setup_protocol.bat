@echo off
setlocal
set KEY=HKCU\Software\Classes\createtask\shell\open\command
reg add "%KEY%" /ve /t REG_SZ /d "wscript.exe \"%~dp0start_hidden.vbs\"" /f >nul
reg add "HKCU\Software\Classes\createtask" /ve /t REG_SZ /d "URL:CreateTask Bridge" /f >nul
reg add "HKCU\Software\Classes\createtask" /v "URL Protocol" /t REG_SZ /d "" /f >nul
echo [OK] Protocol createtask://start registered (silent, no console window).
echo      Tip: install_autostart.bat also registers this and keeps the service alive.
pause
