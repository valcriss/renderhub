# Builds the release agent and its unsigned MSI. Needs WiX 5 (`wix` on the PATH, or -Wix).
param([string]$Wix = 'wix', [string]$Output = 'target/msi')
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-Location (Join-Path $PSScriptRoot '..')

$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
cargo build --release --locked
# WiX 5 targets an older .NET than the ones installed.
$env:DOTNET_ROLL_FORWARD = 'Major'
# The licences of the crates travel with the binaries.
$notices = Join-Path $Output 'THIRD-PARTY-NOTICES.txt'
node scripts/third-party-notices.mjs crates $notices | Out-Host
$msi = Join-Path $Output "renderhub-agent-$version-x64-unsigned.msi"
& $Wix build -arch x64 -d "Version=$version" -d "Bin=target\release" -d "Notices=$notices" packaging/windows/renderhub-agent.wxs -o $msi
Write-Output $msi
