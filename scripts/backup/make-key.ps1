<#
  Make the off-site backup's key pair (3 Dec 2026; REBUILD.md). Run it once, in
  your own terminal. A new key pair means old backups still need the OLD
  private key, so keep every private key you have made in Bitwarden.

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\backup\make-key.ps1 [-ConfigFile <path>] [-KeepKeyring]

  It asks you for a passphrase (twice; typed here, never saved), then:
    1. makes an RSA 4096 key pair with gpg in a temporary keyring under
       %LOCALAPPDATA%\L14Backup (not synced by OneDrive);
    2. saves the PUBLIC key as %LOCALAPPDATA%\L14Backup\backup-public.asc (the
       backup job encrypts with it; a public key is safe anywhere);
    3. writes the PRIVATE key (still locked by your passphrase) to
       %LOCALAPPDATA%\L14Backup\TO-BITWARDEN\ and opens that folder. Put the
       file's text in a Bitwarden Secure Note named
       "Luke 14 website backup private key", shared with the second admin, with
       the passphrase in the note's own field or a second item; print it with
       the recovery codes. Then press Enter here;
    4. deletes the private key file. With -KeepKeyring the temporary keyring
       is kept (setup.ps1 uses it for the first restore test, then deletes it);
       otherwise it is deleted now, and this PC can no longer decrypt anything.
  Prints the key's fingerprint, which REBUILD.md asks you to note in Bitwarden.
#>
[CmdletBinding()]
param([string]$ConfigFile, [switch]$KeepKeyring)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'BackupCommon.psm1') -Force -DisableNameChecking
$cfg = Get-BackupConfig -ConfigFile $ConfigFile
New-Item -ItemType Directory -Force -Path $cfg.home | Out-Null

function Get-Plain([securestring]$s) {
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}

if (Test-Path -LiteralPath $cfg.publicKey) {
  $ans = Read-Host "A backup public key already exists ($($cfg.publicKey)). Make a NEW pair and replace it? Type yes to go on"
  if ($ans -ne 'yes') { Write-Host 'Nothing changed.'; exit 0 }
}

do {
  $p1 = Get-Plain (Read-Host -AsSecureString 'New passphrase for the backup private key (at least 12 characters)')
  $p2 = Get-Plain (Read-Host -AsSecureString 'The same passphrase again')
  if ($p1 -ne $p2) { Write-Host 'They differ; try again.' -ForegroundColor Yellow }
  elseif ($p1.Length -lt 12) { Write-Host 'Too short; use at least 12 characters.' -ForegroundColor Yellow }
} until ($p1 -eq $p2 -and $p1.Length -ge 12)
$p2 = $null

$keyring = Join-Path $cfg.home ('keygen-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
Start-GpgAgent -Config $cfg -GnupgHome $keyring
$h = ConvertTo-GpgPath $keyring
$uid = "Luke 14 Ministries website backup ($(Get-Date -Format 'yyyy-MM'))"
Invoke-Tool -Exe $cfg.gpg -ArgList @('--homedir', $h, '--batch', '--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--quick-gen-key', $uid, 'rsa4096', 'cert', 'never') -StdIn "$p1`n" | Out-Null
$fpr = ((Invoke-Tool -Exe $cfg.gpg -ArgList @('--homedir', $h, '--batch', '--with-colons', '--list-keys', $uid)).Out -split "`n" | Where-Object { $_ -like 'fpr:*' } | Select-Object -First 1).Split(':')[9]
Invoke-Tool -Exe $cfg.gpg -ArgList @('--homedir', $h, '--batch', '--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--quick-add-key', $fpr, 'rsa4096', 'encr', 'never') -StdIn "$p1`n" | Out-Null

Invoke-Tool -Exe $cfg.gpg -ArgList @('--homedir', $h, '--batch', '--armor', '--export', $fpr) -StdOutFile $cfg.publicKey | Out-Null
$drop = Join-Path $cfg.home 'TO-BITWARDEN'
New-Item -ItemType Directory -Force -Path $drop | Out-Null
$secretFile = Join-Path $drop 'luke14-website-backup-PRIVATE-key.asc'
Invoke-Tool -Exe $cfg.gpg -ArgList @('--homedir', $h, '--batch', '--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--armor', '--export-secret-keys', $fpr) -StdIn "$p1`n" -StdOutFile $secretFile | Out-Null
$p1 = $null
& icacls.exe $secretFile /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
Set-Content -LiteralPath (Join-Path $cfg.home 'backup-key-fingerprint.txt') -Value $fpr -Encoding ASCII

Write-Host ''
Write-Host "Key made. Fingerprint: $fpr" -ForegroundColor Green
Write-Host "Public key: $($cfg.publicKey)"
Write-Host ''
Write-Host 'Now, in Bitwarden: new Secure Note "Luke 14 website backup private key", shared with the second admin.'
Write-Host '  Paste the whole text of the file that just opened (BEGIN to END lines), the passphrase, and the fingerprint above.'
Write-Host '  Print the note with the recovery codes. Do not save the file anywhere else.'
Start-Process explorer.exe -ArgumentList "/select,`"$secretFile`""
Read-Host 'Press Enter once it is saved in Bitwarden (the file is then deleted)'
Remove-Item -LiteralPath $secretFile -Force
Remove-Item -LiteralPath $drop -Force -ErrorAction SilentlyContinue
Write-Host 'Private key file deleted.'

Stop-GpgAgent -Config $cfg -GnupgHome $keyring
if ($KeepKeyring) {
  Set-Content -LiteralPath (Join-Path $cfg.home 'keygen-path.txt') -Value $keyring -Encoding ASCII
  Write-Host "Temporary keyring kept for the first restore test: $keyring"
} else {
  Remove-Item -LiteralPath $keyring -Recurse -Force
  Write-Host 'Temporary keyring deleted: this PC can no longer decrypt backups.'
}
