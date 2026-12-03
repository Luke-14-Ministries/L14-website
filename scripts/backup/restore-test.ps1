<#
  Restore test for the off-site backup (3 Dec 2026; REBUILD.md). Run it in
  your own terminal once a year, and whenever anything about the backup
  changes. Needs Docker Desktop running and the backup PRIVATE key.

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\backup\restore-test.ps1
      [-File <path to l14-backup-....tar.gpg>]   default: the newest in the backup folder
      [-PrivateKeyFile <path>]                   the private key exported from Bitwarden
      [-GnupgHome <path>]                        or a keyring that already holds it (make-key.ps1)
      [-ConfigFile <path>]

  It asks for the key's passphrase (typed here, never saved), then:
    1. decrypts and unpacks the backup into a temporary folder;
    2. checks every dump file and every Storage file against manifest.json's
       SHA-256s, and the file count per bucket;
    3. starts a throwaway local Supabase (project "l14-restore", ports
       5752x, Docker) with no migrations, as a brand-new project would be;
    4. loads roles.sql, schema.sql, extras.sql and data.sql the way REBUILD.md
       case (a) says, and compares the rows in every table with the manifest;
       uploads the Storage files (storage-upload.mjs), downloads them again
       and compares every SHA-256;
    5. stops the throwaway Supabase, deletes its data and every decrypted file.
  It prints counts only (table names and numbers), never a row.
  Ends RESTORE TEST PASSED or RESTORE TEST FAILED with the reasons.
#>
[CmdletBinding()]
param(
  [string]$File,
  [string]$PrivateKeyFile,
  [string]$GnupgHome,
  [string]$ConfigFile,
  [securestring]$Passphrase
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'BackupCommon.psm1') -Force -DisableNameChecking
$cfg = Get-BackupConfig -ConfigFile $ConfigFile
$log = Start-Log -Config $cfg -Prefix 'restore-test'
$psql = Join-Path $cfg.pgBin 'psql.exe'
$tmp = Join-Path $env:TEMP ("l14-restore-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
$unpacked = Join-Path $tmp 'backup'
$stack = Join-Path $tmp 'stack'
$ownHome = $false
$stackUp = $false
$problems = New-Object System.Collections.Generic.List[string]
$dockerBin = 'C:\Program Files\Docker\Docker\resources\bin'
if (Test-Path $dockerBin) { $env:PATH = "$dockerBin;$env:PATH" }
$npx = (Get-Command npx.cmd -ErrorAction Stop).Source

function Invoke-Supabase([string[]]$ArgList) {
  Invoke-Tool -Exe $npx -ArgList (@('--yes', 'supabase@latest') + $ArgList + @('--workdir', $stack))
}

try {
  if (-not $File) {
    $File = (Get-ChildItem -LiteralPath $cfg.outDir -Filter 'l14-backup-*.tar.gpg' | Sort-Object Name -Descending | Select-Object -First 1).FullName
    if (-not $File) { throw "No backup found in $($cfg.outDir)." }
  }
  Write-Log "Restore test of $([IO.Path]::GetFileName($File)). Log: $log"
  New-Item -ItemType Directory -Force -Path $unpacked, $stack | Out-Null

  # 1. Decrypt.
  if (-not $GnupgHome) {
    if (-not $PrivateKeyFile) { throw 'Give -PrivateKeyFile (the key from Bitwarden saved to a file outside OneDrive) or -GnupgHome.' }
    $GnupgHome = Join-Path $tmp 'gnupg'; $ownHome = $true
    Start-GpgAgent -Config $cfg -GnupgHome $GnupgHome
    Invoke-Tool -Exe $cfg.gpg -ArgList @('--homedir', (ConvertTo-GpgPath $GnupgHome), '--batch', '--import', (ConvertTo-GpgPath $PrivateKeyFile)) | Out-Null
  }
  if (-not $Passphrase) { $Passphrase = Read-Host -AsSecureString 'Passphrase of the backup private key' }
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Passphrase)
  try { $pp = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  $tar = Join-Path $tmp 'backup.tar'
  Start-GpgAgent -Config $cfg -GnupgHome $GnupgHome
  Invoke-Tool -Exe $cfg.gpg -ArgList @('--homedir', (ConvertTo-GpgPath $GnupgHome), '--batch', '--yes', '--pinentry-mode', 'loopback', '--passphrase-fd', '0',
    '--output', (ConvertTo-GpgPath $tar), '--decrypt', (ConvertTo-GpgPath $File)) -StdIn "$pp`n" | Out-Null
  $pp = $null
  Invoke-Tool -Exe (Join-Path $env:SystemRoot 'System32\tar.exe') -ArgList @('-xf', $tar, '-C', $unpacked) | Out-Null
  Remove-Item -LiteralPath $tar -Force
  Write-Log 'Decrypted and unpacked.'

  # 2. Files against the manifest.
  $m = Get-Content -LiteralPath (Join-Path $unpacked 'manifest.json') -Raw | ConvertFrom-Json
  foreach ($p in $m.dumps.PSObject.Properties) {
    if ((Get-Sha256 (Join-Path $unpacked $p.Name)) -ne $p.Value) { $problems.Add("$($p.Name) does not match its SHA-256.") }
  }
  $okFiles = 0
  foreach ($f in @($m.files)) {
    $path = Join-Path (Join-Path (Join-Path $unpacked 'files') $f.bucket) ($f.key -replace '/', '\')
    if (-not (Test-Path -LiteralPath $path)) { $problems.Add("Missing file $($f.bucket)/$($f.key).") }
    elseif ((Get-Sha256 $path) -ne $f.sha256) { $problems.Add("File $($f.bucket)/$($f.key) does not match its SHA-256.") }
    else { $okFiles++ }
  }
  foreach ($b in $m.buckets.PSObject.Properties) {
    $n = @($m.files | Where-Object { $_.bucket -eq $b.Name }).Count
    if ($n -ne [int]$b.Value.files) { $problems.Add("Bucket $($b.Name): manifest says $($b.Value.files) files, the backup holds $n.") }
  }
  Write-Log "Files: $okFiles of $(@($m.files).Count) verified."

  # 3. A throwaway Supabase with no migrations.
  Invoke-Tool -Exe $npx -ArgList @('--yes', 'supabase@latest', 'init', '--workdir', $stack, '--force') | Out-Null
  # The CLI writes config.jsonc (late 2026) or config.toml (before); the
  # default port numbers are the same in both, so they are swapped as numbers.
  $conf = @('supabase\config.jsonc', 'supabase\config.toml') | ForEach-Object { Join-Path $stack $_ } | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  if (-not $conf) { throw 'supabase init made no config file; is the Supabase CLI working (npx supabase --version)?' }
  $c = Get-Content -LiteralPath $conf -Raw
  $c = $c -replace '("?project_id"?\s*[:=]\s*")[^"]*"', '${1}l14-restore"'
  $ports = @{ '54321' = '57521'; '54322' = '57522'; '54320' = '57520'; '54323' = '57523'; '54324' = '57524'; '54327' = '57527'; '54329' = '57529'; '8083' = '57583' }
  foreach ($k in $ports.Keys) { $c = $c -replace "(port`"?\s*[:=]\s*)$k\b", "`${1}$($ports[$k])" }
  $c = $c -replace '("?major_version"?\s*[:=]\s*)\d+', "`${1}$($m.serverVersion.Split('.')[0])"
  [IO.File]::WriteAllText($conf, $c, (New-Object Text.UTF8Encoding($false)))
  Write-Log 'Starting a throwaway local Supabase (a few minutes the first time).'
  $stackUp = $true
  Invoke-Supabase @('start', '-x', 'realtime,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor') | Out-Null
  $local = @{ PGHOST = '127.0.0.1'; PGPORT = '57522'; PGDATABASE = 'postgres'; PGUSER = 'postgres'; PGPASSWORD = 'postgres'; PGSSLMODE = 'disable' }

  # 4. Load it as REBUILD.md case (a) does, then count.
  # -Replica loads with triggers and foreign-key checks off, by SET inside the
  # session (Supabase lets postgres SET it, not pass it at connection time).
  function Load([string]$Name, [hashtable]$Env, [switch]$Expected, [switch]$Replica) {
    $a = @('-X', '-q', '-v', 'ON_ERROR_STOP=0')
    if ($Replica) { $a += @('-c', 'set session_replication_role = replica') }
    $r = Invoke-Tool -Exe $psql -ArgList ($a + @('-f', (Join-Path $unpacked $Name))) -Env $Env -AllowFail
    $errs = @(($r.Err -split "`n") | Where-Object { $_ -match 'ERROR:' })
    Write-Log ("Loaded {0}: {1} errors{2}" -f $Name, $errs.Count, $(if ($Expected) { ' (expected: platform roles and the public schema already exist)' } else { '' }))
    $errs | Select-Object -First 8 | ForEach-Object { Write-Log ("  " + ($_ -replace '^psql:[^:]*:\d+: ', '')) }
    return $errs.Count
  }
  [void](Load 'roles.sql' $local -Expected)
  [void](Load 'schema.sql' $local -Expected)
  [void](Load 'extras.sql' $local)
  $dataErrors = Load 'data.sql' $local -Replica
  if ($dataErrors -gt 0) { $problems.Add("data.sql loaded with $dataErrors errors (see the log).") }

  $okTables = 0; $rows = 0
  foreach ($t in $m.tables.PSObject.Properties) {
    $parts = $t.Name.Split('.')
    $sql = "select count(*) from `"$($parts[0])`".`"$($parts[1])`""
    $r = Invoke-Tool -Exe $psql -ArgList @('-X', '-At', '-c', $sql) -Env $local -AllowFail
    $got = if ($r.ExitCode -eq 0) { [int]($r.Out.Trim()) } else { -1 }
    if ($got -eq [int]$t.Value) { $okTables++; $rows += $got }
    else { $problems.Add("$($t.Name): manifest $($t.Value) rows, restored $(if ($got -lt 0) { 'no table' } else { $got }).") }
  }
  $tableCount = @($m.tables.PSObject.Properties).Count
  Write-Log "Tables: $okTables of $tableCount match ($rows rows)."

  # Storage: upload the files the way REBUILD.md case (a) does, download them
  # again, and compare every SHA-256.
  $envOut = (Invoke-Supabase @('status', '-o', 'env')).Out
  $st = @{}
  foreach ($line in ($envOut -split "`n")) { if ($line -match '^([A-Z0-9_]+)="?(.*?)"?\s*$') { $st[$Matches[1]] = $Matches[2] } }
  $s3Local = @{ S3_ENDPOINT = $st['STORAGE_S3_URL']; S3_REGION = $st['S3_PROTOCOL_REGION']; S3_KEY_ID = $st['S3_PROTOCOL_ACCESS_KEY_ID']; S3_SECRET = $st['S3_PROTOCOL_ACCESS_KEY_SECRET'] }
  $okRound = 0
  if (@($m.files).Count -gt 0) {
    Invoke-Tool -Exe $cfg.node -ArgList @((Join-Path $PSScriptRoot 'storage-upload.mjs'), $unpacked) -Env $s3Local | Out-Null
    $again = Join-Path $tmp 'redownload'
    Invoke-Tool -Exe $cfg.node -ArgList @((Join-Path $PSScriptRoot 'storage-download.mjs'), $again) -Env $s3Local | Out-Null
    $back = @{}
    foreach ($f in @((Get-Content -LiteralPath (Join-Path $again 'files-manifest.json') -Raw | ConvertFrom-Json).files)) { $back["$($f.bucket)/$($f.key)"] = $f.sha256 }
    foreach ($f in @($m.files)) {
      if ($back["$($f.bucket)/$($f.key)"] -eq $f.sha256) { $okRound++ } else { $problems.Add("Storage round trip: $($f.bucket)/$($f.key) did not come back the same.") }
    }
  }
  Write-Log "Storage round trip: $okRound of $(@($m.files).Count) files uploaded and read back unchanged."

  if ($problems.Count -eq 0) {
    Write-Log "RESTORE TEST PASSED: $okTables/$tableCount tables, $rows rows; $okFiles/$(@($m.files).Count) files verified and $okRound restored."
    $exitCode = 0
  } else {
    Write-Log "RESTORE TEST FAILED ($($problems.Count) problems):"
    $problems | ForEach-Object { Write-Log "  - $_" }
    $exitCode = 1
  }
} catch {
  Write-Log "RESTORE TEST FAILED: $($_.Exception.Message)"
  $exitCode = 1
} finally {
  if ($stackUp) {
    try { Invoke-Supabase @('stop', '--no-backup') | Out-Null; Write-Log 'Throwaway Supabase stopped and its data deleted.' }
    catch { Write-Log "Could not stop the throwaway Supabase: $($_.Exception.Message). Run: npx supabase stop --no-backup --project-id l14-restore" }
  }
  if ($GnupgHome) { Stop-GpgAgent -Config $cfg -GnupgHome $GnupgHome }
  if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
  if (Test-Path -LiteralPath $tmp) { Write-Log "WARNING: could not delete $tmp; delete it by hand (it holds decrypted data)." }
  else { Write-Log 'Temporary files deleted.' }
}
exit $exitCode
