# Tries the update route of Windows Installer for the current user: install, upgrade
# while the agent runs, refused downgrade, way back, removal. It refuses to touch an
# existing installation, and runs the agent on a throwaway data directory.
param([Parameter(Mandatory)][string]$Old, [Parameter(Mandatory)][string]$New, [Parameter(Mandatory)][string]$Work)
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:LOCALAPPDATA 'Programs\RenderHub Agent'
if (Test-Path $folder) { throw "Already installed in $folder" }
$data = Join-Path $Work 'msi-data'
$agent = Join-Path $folder 'renderhub-agent.exe'
$elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole('Administrators')
"elevated: $elevated"

function Invoke-Msiexec([string]$Action, [string]$Msi, [string]$Log) {
    $arguments = $Action, "`"$((Resolve-Path $Msi).Path)`"", '/qn', '/norestart', '/l*v', "`"$(Join-Path $Work $Log)`""
    (Start-Process msiexec.exe -ArgumentList $arguments -Wait -PassThru).ExitCode
}

try {
    "install old: $(Invoke-Msiexec '/i' $Old 'install.log')"
    & $agent version
    & $agent --data-dir $data start
    "upgrade while running: $(Invoke-Msiexec '/i' $New 'upgrade.log')"
    "version after upgrade: $(& $agent version)"
    "running after upgrade: $([bool](Get-Process renderhub-agentw -ErrorAction SilentlyContinue | Where-Object Path -like "$folder*"))"
    & $agent --data-dir $data stop
    "downgrade over new: $(Invoke-Msiexec '/i' $Old 'downgrade.log')"
    "remove new: $(Invoke-Msiexec '/x' $New 'remove-new.log')"
    "reinstall old: $(Invoke-Msiexec '/i' $Old 'reinstall.log')"
    "version after way back: $(& $agent version)"
    "data kept: $(Test-Path (Join-Path $data 'agent\state.db'))"
}
finally {
    if (Test-Path $agent) { & $agent --data-dir $data stop | Out-Null }
    "remove old: $(Invoke-Msiexec '/x' $Old 'remove-old.log')"
    "left installed: $(Test-Path $agent)"
}
