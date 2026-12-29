$ErrorActionPreference = 'Stop'

$Source = Join-Path $PSScriptRoot 'service-agent.ps1'
if (-not (Test-Path -LiteralPath $Source)) {
    throw "Launcher not found: $Source"
}

$TargetDir = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps'
$Target = Join-Path $TargetDir 'service-agent.cmd'
New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null

$Content = @"
@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$Source" %*
exit /b %ERRORLEVEL%
"@

Set-Content -LiteralPath $Target -Value $Content -Encoding ASCII
Write-Host "Installed command: service-agent"
Write-Host "Launcher: $Source"
Write-Host 'Open a new terminal and run: service-agent'
