[CmdletBinding()]
param(
    [switch]$NoBrowser,
    [switch]$Check,
    [string]$ReleaseRoot
)

$ErrorActionPreference = 'Stop'

if (-not $ReleaseRoot) {
    if (
        (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'app\main.py')) -and
        (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'requirements.txt'))
    ) {
        $ReleaseRoot = $PSScriptRoot
    } else {
        $ReleaseRoot = 'F:\Desktop\ServiceAgent\Release\ServiceAgent-v0.9.0'
    }
}
$ReleaseRoot = [System.IO.Path]::GetFullPath($ReleaseRoot)
$Requirements = Join-Path $ReleaseRoot 'requirements.txt'
$EnvExample = Join-Path $ReleaseRoot '.env.example'
$EnvFile = Join-Path $ReleaseRoot '.env'
$VenvRoot = Join-Path $ReleaseRoot '.venv'
$VenvPython = Join-Path $VenvRoot 'Scripts\python.exe'
$RequirementsStamp = Join-Path $VenvRoot '.requirements.sha256'

$PythonCandidates = @(
    'D:\anaconda3\python.exe',
    'C:\Python311\python.exe',
    'C:\Program Files\Python311\python.exe'
)
$BasePython = $PythonCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1

if (-not (Test-Path -LiteralPath $ReleaseRoot)) {
    throw "Release directory not found: $ReleaseRoot"
}
if (-not $BasePython) {
    $PythonCommand = Get-Command py -ErrorAction SilentlyContinue
    if ($PythonCommand) {
        $Candidate = & py -3.11 -c "import sys; print(sys.executable)" 2>$null
        if ($LASTEXITCODE -eq 0 -and $Candidate -and (Test-Path -LiteralPath $Candidate)) {
            $BasePython = $Candidate.Trim()
        }
    }
}
if (-not $BasePython) {
    throw 'Python 3.11 was not found. Install Python 3.11 or set D:\anaconda3\python.exe.'
}

if ($Check) {
    Write-Host "Release: $ReleaseRoot"
    Write-Host "Python:  $BasePython"
    Write-Host 'ServiceAgent launcher check: OK'
    exit 0
}

Set-Location -LiteralPath $ReleaseRoot

function Install-Requirements {
    param([string]$PythonExe)

    Write-Host '[ServiceAgent] Installing Python dependencies...'
    & $PythonExe -m pip install --disable-pip-version-check -r $Requirements
    if ($LASTEXITCODE -ne 0) {
        throw "Dependency installation failed with exit code $LASTEXITCODE"
    }
    $Hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $Requirements).Hash
    Set-Content -LiteralPath $RequirementsStamp -Value $Hash -Encoding ASCII
}

if (-not (Test-Path -LiteralPath $VenvPython)) {
    Write-Host '[ServiceAgent] Creating Python virtual environment...'
    & $BasePython -m venv $VenvRoot
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $VenvPython)) {
        throw "Failed to create virtual environment at $VenvRoot"
    }
}

$RequiredHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $Requirements).Hash
$InstalledHash = if (Test-Path -LiteralPath $RequirementsStamp) {
    (Get-Content -Raw -LiteralPath $RequirementsStamp).Trim()
} else {
    ''
}
if ($InstalledHash -ne $RequiredHash) {
    Install-Requirements -PythonExe $VenvPython
}

function New-RandomSecret {
    return (
        [guid]::NewGuid().ToString('N') +
        [guid]::NewGuid().ToString('N') +
        [guid]::NewGuid().ToString('N')
    )
}

function New-InitialPassword {
    $Alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%'
    return -join (1..20 | ForEach-Object {
        Get-Random -InputObject $Alphabet.ToCharArray()
    })
}

$GeneratedCredentials = $false
if (-not (Test-Path -LiteralPath $EnvFile)) {
    Copy-Item -LiteralPath $EnvExample -Destination $EnvFile
    $GeneratedCredentials = $true
}

$EnvText = Get-Content -Raw -LiteralPath $EnvFile
$SecretValue = ([regex]::Match($EnvText, '(?m)^SERVICEAGENT_SECRET=(.*)$')).Groups[1].Value.Trim()
if (-not $SecretValue -or $SecretValue.Length -lt 32 -or $SecretValue -like 'replace-with-*') {
    $NewSecret = New-RandomSecret
    $EnvText = [regex]::Replace(
        $EnvText,
        '(?m)^SERVICEAGENT_SECRET=.*$',
        "SERVICEAGENT_SECRET=$NewSecret"
    )
    $GeneratedCredentials = $true
}

$PasswordValue = ([regex]::Match($EnvText, '(?m)^SERVICEAGENT_ADMIN_PASSWORD=(.*)$')).Groups[1].Value.Trim()
if (-not $PasswordValue -or $PasswordValue.Length -lt 8 -or $PasswordValue -like 'replace-with-*') {
    $NewPassword = New-InitialPassword
    $EnvText = [regex]::Replace(
        $EnvText,
        '(?m)^SERVICEAGENT_ADMIN_PASSWORD=.*$',
        "SERVICEAGENT_ADMIN_PASSWORD=$NewPassword"
    )
    [System.IO.File]::WriteAllText($EnvFile, $EnvText, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host ''
    Write-Host '[ServiceAgent] Initial administrator credentials generated:'
    Write-Host '  Username: admin'
    Write-Host "  Password: $NewPassword"
    Write-Host '  These values are stored in .env for the first startup only.'
    Write-Host ''
} elseif ($GeneratedCredentials) {
    [System.IO.File]::WriteAllText($EnvFile, $EnvText, (New-Object System.Text.UTF8Encoding($false)))
}

$HostValue = ([regex]::Match((Get-Content -Raw -LiteralPath $EnvFile), '(?m)^SERVICEAGENT_HOST=(.*)$')).Groups[1].Value.Trim()
$PortValue = ([regex]::Match((Get-Content -Raw -LiteralPath $EnvFile), '(?m)^SERVICEAGENT_PORT=(.*)$')).Groups[1].Value.Trim()
if (-not $HostValue) { $HostValue = '127.0.0.1' }
if (-not $PortValue) { $PortValue = '8000' }
$DisplayHost = if ($HostValue -eq '0.0.0.0') { '127.0.0.1' } else { $HostValue }
$Url = "http://${DisplayHost}:${PortValue}"

try {
    $Health = Invoke-RestMethod -Uri "$Url/healthz" -TimeoutSec 2 -ErrorAction Stop
    if ($Health.status -eq 'ok') {
        Write-Host "[ServiceAgent] Already running: $Url"
        if (-not $NoBrowser) {
            Start-Process $Url | Out-Null
        }
        exit 0
    }
} catch {
    # Not running yet.
}

Write-Host "[ServiceAgent] Starting $Url"
Write-Host '[ServiceAgent] Press Ctrl+C to stop.'

if (-not $NoBrowser) {
    $BrowserCommand = "Start-Sleep -Seconds 2; Start-Process '$Url'"
    Start-Process -FilePath 'powershell.exe' `
        -ArgumentList @('-NoProfile', '-WindowStyle', 'Hidden', '-Command', $BrowserCommand) `
        -WindowStyle Hidden | Out-Null
}

& $VenvPython -m app
exit $LASTEXITCODE
