# Installs and removes the MSI for the current user. Meant for a disposable
# machine: it refuses to touch an existing installation.
param([Parameter(Mandatory)][string]$Msi)
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:LOCALAPPDATA 'Programs\RenderHub Agent'
if (Test-Path $folder) { throw "Already installed in $folder" }

function Invoke-Msiexec([string]$Action) {
    $path = (Resolve-Path $Msi).Path
    $process = Start-Process msiexec.exe -ArgumentList $Action, "`"$path`"", '/qn', '/norestart' -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "msiexec $Action failed: $($process.ExitCode)" }
}

Invoke-Msiexec '/i'
try {
    $reported = & (Join-Path $folder 'renderhub-agent.exe') version
    $expected = "renderhub-agent $((Get-Content (Join-Path $PSScriptRoot '..\package.json') -Raw | ConvertFrom-Json).version)"
    # A test build would announce itself here.
    if ($reported -ne $expected) { throw "Unexpected version: $reported" }
    if (-not (Test-Path (Join-Path $folder 'renderhub-agentw.exe'))) { throw 'Background program missing' }
    foreach ($file in 'LICENSE.txt', 'NOTICE.txt', 'THIRD-PARTY-NOTICES.txt') {
        if (-not (Test-Path (Join-Path $folder $file))) { throw "$file missing" }
    }
}
finally {
    Invoke-Msiexec '/x'
}
if (Test-Path (Join-Path $folder 'renderhub-agent.exe')) { throw 'Still installed after removal' }
Write-Output 'ok  install, version and removal'
