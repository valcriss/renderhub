# Creates the only administrator of the deployed server. Run it in your own terminal.
# The password is generated here, kept encrypted for the current Windows account (DPAPI) and sent on standard input.
# -Copy puts it in the clipboard to sign in.
param([switch] $Copy, [string] $Server = 'monserveur')
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:LOCALAPPDATA 'RenderHub\server'
$file = Join-Path $folder 'ADMIN_PASSWORD.dpapi'
function Get-Password { Get-Content $file | ConvertTo-SecureString | ConvertFrom-SecureString -AsPlainText }

if ($Copy) {
  Get-Password | Set-Clipboard
  Write-Host 'Mot de passe copié dans le presse-papiers.'
  return
}

$email = (Read-Host "Adresse e-mail de l'administrateur").Trim().ToLower()
if ($email -notmatch '^[a-z0-9._+-]+@[a-z0-9.-]+$') { throw 'Adresse non valide.' }
if (-not (Test-Path $file)) {
  New-Item -ItemType Directory -Force $folder | Out-Null
  $value = [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(24)).ToLower()
  ConvertTo-SecureString $value -AsPlainText -Force | ConvertFrom-SecureString | Set-Content $file
}
Get-Password | ssh $Server "docker exec -i -e ADMIN_EMAIL='$email' renderhub-server-1 npm run seed:admin -w @renderhub/server"
if ($LASTEXITCODE -ne 0) { throw 'La création a échoué.' }
Write-Host 'Compte créé. Gardez aussi le mot de passe dans votre gestionnaire (option -Copy).'
