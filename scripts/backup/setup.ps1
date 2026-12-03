<#
  First-time setup of the off-site backup on this PC (3 Dec 2026; REBUILD.md).
  Run it in your own terminal. Have Bitwarden open, and Docker Desktop running.

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\backup\setup.ps1

  In order (each step is its own script, which can be run again alone):
    1. set-secrets.ps1   the database password and the Storage S3 key
    2. make-key.ps1      the key pair; the private key goes to Bitwarden
    3. backup.ps1        the first backup, into the SharePoint folder
    4. restore-test.ps1  decrypts that backup with the new key, restores it
                         into a throwaway local Supabase, and compares counts
    5. the temporary keyring is deleted (this PC can then only encrypt)
    6. register-task.ps1 the weekly task; prints its next run time
#>
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
Import-Module (Join-Path $here 'BackupCommon.psm1') -Force -DisableNameChecking
$cfg = Get-BackupConfig

Write-Host '== 1. Credentials' -ForegroundColor Cyan
& (Join-Path $here 'set-secrets.ps1')
Write-Host '== 2. Key pair' -ForegroundColor Cyan
& (Join-Path $here 'make-key.ps1') -KeepKeyring
$keyring = (Get-Content -LiteralPath (Join-Path $cfg.home 'keygen-path.txt') -Raw).Trim()
try {
  Write-Host '== 3. First backup' -ForegroundColor Cyan
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'backup.ps1')
  if ($LASTEXITCODE -ne 0) { throw 'The first backup failed; see the message above.' }
  Write-Host '== 4. Restore test' -ForegroundColor Cyan
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'restore-test.ps1') -GnupgHome $keyring
  if ($LASTEXITCODE -ne 0) { Write-Host 'The restore test did not pass; the task is registered anyway so backups keep running. Send the log to whoever helps you.' -ForegroundColor Yellow }
} finally {
  Write-Host '== 5. Removing the temporary keyring' -ForegroundColor Cyan
  Stop-GpgAgent -Config $cfg -GnupgHome $keyring
  Remove-Item -LiteralPath $keyring -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath (Join-Path $cfg.home 'keygen-path.txt') -Force -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $keyring) { Write-Host "Delete this folder by hand: $keyring" -ForegroundColor Yellow }
  else { Write-Host 'Done: this PC can no longer decrypt backups.' }
}
Write-Host '== 6. Weekly task' -ForegroundColor Cyan
& (Join-Path $here 'register-task.ps1')
