# Secrets of the RenderHub server stack, kept on this PC encrypted for the current Windows account (DPAPI).
# Run it in your own terminal. Without argument: creates the missing ones. With a name: copies it to the clipboard.
param([ValidateSet('POSTGRES_PASSWORD', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'SECRETS_ENCRYPTION_KEY')] [string] $Copy)
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:LOCALAPPDATA 'RenderHub\server'
$names = 'POSTGRES_PASSWORD', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'SECRETS_ENCRYPTION_KEY'

if ($Copy) {
  Get-Content (Join-Path $folder "$Copy.dpapi") | ConvertTo-SecureString | ConvertFrom-SecureString -AsPlainText | Set-Clipboard
  Write-Host "$Copy copié dans le presse-papiers."
  return
}

New-Item -ItemType Directory -Force $folder | Out-Null
foreach ($name in $names) {
  $file = Join-Path $folder "$name.dpapi"
  # Never replaced: the database, the storage and the encrypted secrets depend on them.
  if (Test-Path $file) { Write-Host "$name existe déjà, conservé."; continue }
  $bytes = [System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
  $value = if ($name -eq 'SECRETS_ENCRYPTION_KEY') { [Convert]::ToBase64String($bytes) } else { [Convert]::ToHexString($bytes).ToLower() }
  ConvertTo-SecureString $value -AsPlainText -Force | ConvertFrom-SecureString | Set-Content $file
  Write-Host "$name créé."
}
Write-Host "Secrets dans $folder. Gardez-en aussi une copie dans un gestionnaire de mots de passe."
