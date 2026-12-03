<#
  Save the off-site backup's credentials on this PC (3 Dec 2026; REBUILD.md).
  Run it in your own terminal; nothing you type is shown or leaves this PC.

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\backup\set-secrets.ps1 [-ConfigFile <path>] [-Only db|s3]

  It asks for:
    - the database password (Supabase -> Project Settings -> Database: the
      "postgres" user's password; reset it there if nobody has it, which is
      safe because the site itself never uses it);
    - a Storage S3 access key id and secret (Supabase -> Project Settings ->
      Storage -> S3 Connection -> New access key; name it "offsite backup PC").
  Each is saved with Windows DPAPI under %LOCALAPPDATA%\L14Backup\secrets
  (readable only by this Windows user on this PC; not synced by OneDrive) and
  checked at once: a database "select 1" and a Storage bucket list.
#>
[CmdletBinding()]
param([string]$ConfigFile, [ValidateSet('db', 's3', 'all')][string]$Only = 'all')
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'BackupCommon.psm1') -Force -DisableNameChecking
$cfg = Get-BackupConfig -ConfigFile $ConfigFile
New-Item -ItemType Directory -Force -Path $cfg.home | Out-Null

if ($Only -in 'db', 'all') {
  Write-Host "Database: $($cfg.dbUser) at $($cfg.dbHost)"
  Write-Secret -Config $cfg -Name 'db-password' -Value (Read-Host -AsSecureString 'Database password')
  $db = Get-DbEnv -Config $cfg -Password (Read-Secret -Config $cfg -Name 'db-password')
  $r = Invoke-Tool -Exe (Join-Path $cfg.pgBin 'psql.exe') -ArgList @('-X', '-At', '-c', 'select 1') -Env $db -AllowFail
  if ($r.ExitCode -eq 0) { Write-Host 'Database password saved and works.' -ForegroundColor Green }
  else { Write-Host "Saved, but the database refused it: $($r.Err.Trim()). Run this again with -Only db." -ForegroundColor Red }
}

if ($Only -in 's3', 'all') {
  Write-Host "Storage S3 endpoint: $($cfg.s3Endpoint)"
  Write-Secret -Config $cfg -Name 's3-key-id' -Value (Read-Host -AsSecureString 'S3 access key id')
  Write-Secret -Config $cfg -Name 's3-secret' -Value (Read-Host -AsSecureString 'S3 secret access key')
  $probe = Join-Path $env:TEMP ('l14-s3probe-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
  try {
    $s3Env = @{ S3_ENDPOINT = $cfg.s3Endpoint; S3_REGION = $cfg.s3Region; S3_KEY_ID = (Read-Secret -Config $cfg -Name 's3-key-id'); S3_SECRET = (Read-Secret -Config $cfg -Name 's3-secret') }
    $r = Invoke-Tool -Exe $cfg.node -ArgList @((Join-Path $PSScriptRoot 'storage-download.mjs'), $probe) -Env $s3Env -AllowFail
    if ($r.ExitCode -eq 0) { Write-Host "Storage key saved and works ($($r.Out.Trim()))." -ForegroundColor Green }
    else { Write-Host "Saved, but Storage refused it: $($r.Err.Trim()). Run this again with -Only s3." -ForegroundColor Red }
  } finally {
    if (Test-Path -LiteralPath $probe) { Remove-Item -LiteralPath $probe -Recurse -Force }
  }
}
