# CreateTask bridge repair - ASCII only, safe to run repeatedly.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File F:\Desktop\CreateTask\fix_bridge.ps1
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root
Write-Host '=== CreateTask bridge repair ===' -ForegroundColor Cyan

# 1) cmd.exe / wscript are picky about line endings: force CRLF on scripts
Get-ChildItem -LiteralPath $root -File -ErrorAction SilentlyContinue |
  Where-Object { $_.Extension -in '.bat', '.cmd', '.vbs' } |
  ForEach-Object {
    $t = [IO.File]::ReadAllText($_.FullName)
    $t = ($t -replace "`r`n", "`n") -replace "`n", "`r`n"
    [IO.File]::WriteAllText($_.FullName, $t, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host ('  CRLF fixed: ' + $_.Name)
  }

# 2) node.js
$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Host '[ERROR] node.exe not found in PATH. Install Node.js LTS first.' -ForegroundColor Red
  Read-Host 'Press Enter to exit'
  exit 1
}
$node = $nodeCmd.Source
Write-Host ('  node: ' + $node)
& $node -v

# 3) autostart + createtask:// protocol (registry provider, no quoting pitfalls)
$vbs = Join-Path $root 'start_hidden.vbs'
try {
  $runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
  New-Item -Path $runKey -Force | Out-Null
  Set-ItemProperty -Path $runKey -Name 'CreateTaskBridgeDaemon' -Value ('wscript.exe "' + $vbs + '" daemon')
  $protoKey = 'HKCU:\Software\Classes\createtask'
  New-Item -Path $protoKey -Force | Out-Null
  Set-Item -Path $protoKey -Value 'URL:CreateTask Bridge'
  New-ItemProperty -Path $protoKey -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
  $cmdKey = Join-Path $protoKey 'shell\open\command'
  New-Item -Path $cmdKey -Force | Out-Null
  Set-Item -Path $cmdKey -Value ('wscript.exe "' + $vbs + '"')
  Write-Host '  autostart + createtask://start registered'
} catch {
  Write-Host ('  [WARN] registry: ' + $_.Exception.Message) -ForegroundColor Yellow
}

# 4) stop old daemon instances and a stale bridge on port 8765 (node only)
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf('auto_bridge_daemon.js', [StringComparison]::OrdinalIgnoreCase) -ge 0 } |
  ForEach-Object {
    Write-Host ('  stopping old daemon pid=' + $_.ProcessId)
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }
Remove-Item -LiteralPath (Join-Path $root 'daemon.pid') -Force -ErrorAction SilentlyContinue
try {
  $conns = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction Stop
  foreach ($c in $conns) {
    $proc = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $c.OwningProcess) -ErrorAction SilentlyContinue
    if ($proc -and $proc.Name -eq 'node.exe') {
      Write-Host ('  stopping stale bridge pid=' + $c.OwningProcess)
      Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
      Start-Sleep -Milliseconds 600
    } elseif ($proc) {
      Write-Host ('  [WARN] port 8765 is held by ' + $proc.Name + ' pid=' + $c.OwningProcess) -ForegroundColor Yellow
    }
  }
} catch {
  Write-Host '  (port check skipped)'
}

# 5) start the daemon directly (no VBS dependency)
$daemon = Join-Path $root 'auto_bridge_daemon.js'
if (-not (Test-Path -LiteralPath $daemon)) {
  Write-Host '[ERROR] auto_bridge_daemon.js is missing.' -ForegroundColor Red
  Read-Host 'Press Enter to exit'
  exit 1
}
Start-Process -FilePath $node -ArgumentList ('"' + $daemon + '"') -WorkingDirectory $root -WindowStyle Hidden
Write-Host '  daemon started (hidden)'

# 6) wait for /health
$ok = $false
$content = ''
for ($i = 0; $i -lt 12; $i++) {
  Start-Sleep -Seconds 1
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8765/health' -TimeoutSec 3
    $content = $r.Content
    $ok = $true
    break
  } catch { }
}
if ($ok) {
  Write-Host ('  /health: ' + $content) -ForegroundColor Green
  Write-Host '  Bridge is ONLINE. Go back to the wizard page.' -ForegroundColor Green
} else {
  Write-Host '  [WARN] /health did not respond within 12s.' -ForegroundColor Yellow
  Write-Host '  Check bridge_daemon.log in this folder. Manual fallback:'
  Write-Host ('    cd /d "' + $root + '"')
  Write-Host '    node bridge_server.js'
}
Write-Host ''
Read-Host 'Press Enter to exit'
