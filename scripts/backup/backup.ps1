<#
  The weekly off-site backup of the live site's data (Lawrence, 3 Dec 2026;
  REBUILD.md says how to restore from it, DECISIONS.md why it is kept this way).

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\backup\backup.ps1
      [-ConfigFile <path>]   settings other than the live defaults (a test copy)
      [-NoRecord]            don't add the row to public.offsite_backups
      [-NoPrune]             don't delete old backups

  The Windows task "Luke 14 website off-site backup" (register-task.ps1) runs
  it each week. One run:

    1. dumps the database with pg_dump 17 (the server's major version): roles
       (no passwords), the public schema, and the data of public, auth,
       storage and the migration ledger (sessions, tokens and logs left out);
       plus extras.sql: extensions, the triggers on auth.users, the storage
       policies, and the cron job's name;
    2. downloads every Storage object (storage-download.mjs) and checks the
       count per bucket against storage.objects;
    3. writes manifest.json: rows per table (from the dump itself), files per
       bucket, and a SHA-256 for every file;
    4. packs it (tar) and encrypts it with the backup PUBLIC key (gpg). This PC
       cannot decrypt it; the private key is only in Bitwarden (two people)
       and on paper with the recovery codes;
    5. writes l14-backup-YYYY-MM-DD.tar.gpg into the synced SharePoint folder
       "Website Backups (encrypted)", keeps 8 weekly and 12 monthly copies and
       deletes older ones;
    6. records one row (counts only) in public.offsite_backups, which the staff
       Overview reads ("Last off-site backup: N days ago").

  Nothing readable is left behind: the working folder in %TEMP% is deleted
  whether the run succeeds or not. A failed run writes its log under
  %LOCALAPPDATA%\L14Backup\logs and shows a Windows notification.
  Secrets come from set-secrets.ps1 (DPAPI files in %LOCALAPPDATA%\L14Backup\secrets).
#>
[CmdletBinding()]
param(
  [string]$ConfigFile,
  [switch]$NoRecord,
  [switch]$NoPrune
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'BackupCommon.psm1') -Force -DisableNameChecking

$cfg = Get-BackupConfig -ConfigFile $ConfigFile
$log = Start-Log -Config $cfg -Prefix 'backup'
$stamp = Get-Date -Format 'yyyy-MM-dd'
$work = Join-Path $env:TEMP ("l14-backup-{0}-{1}" -f $stamp, [guid]::NewGuid().ToString('N').Substring(0, 8))
$tarPath = "$work.tar"
$encTmp = "$work.tar.gpg"
$psql = Join-Path $cfg.pgBin 'psql.exe'
$pgDump = Join-Path $cfg.pgBin 'pg_dump.exe'
$pgDumpAll = Join-Path $cfg.pgBin 'pg_dumpall.exe'

# Data left out of the dump: the ledgers each platform service keeps for
# itself, and sign-in sessions, tokens and logs (worthless after a restore).
$excludeData = @(
  'auth.schema_migrations', 'auth.sessions', 'auth.refresh_tokens', 'auth.mfa_amr_claims', 'auth.mfa_challenges',
  'auth.flow_state', 'auth.one_time_tokens', 'auth.audit_log_entries', 'storage.migrations',
  # Storage features we don't use, whose tables only the platform may write
  # (a restore into a new project refused them; found 3 Dec 2026).
  'storage.buckets_vectors', 'storage.vector_indexes', 'storage.buckets_analytics',
  'storage.s3_multipart_uploads', 'storage.s3_multipart_uploads_parts'
)

function Invoke-Psql([hashtable]$DbEnv, [string]$Sql) {
  (Invoke-Tool -Exe $psql -ArgList @('-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', $Sql) -Env $DbEnv).Out
}

$exitCode = 1
$gpgHome = $null
try {
  Write-Log "Off-site backup ($($cfg.profile)) starting. Log: $log"
  foreach ($exe in @($psql, $pgDump, $pgDumpAll, $cfg.gpg)) {
    if (-not (Test-Path -LiteralPath $exe)) { throw "Not found: $exe. REBUILD.md, case (c), lists what the job needs." }
  }
  if (-not (Test-Path -LiteralPath $cfg.publicKey)) { throw "The backup public key is missing ($($cfg.publicKey)). Run make-key.ps1, or copy backup-public-key.asc from the backup folder." }

  # A run that was killed (the hour limit, a power cut, sleep) never reached
  # its clean-up, and left the whole database readable in %TEMP% (security
  # review, 8 Dec 2026). Remove any such leftovers first: anything of ours
  # there older than two hours.
  Get-ChildItem -LiteralPath $env:TEMP -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like 'l14-backup-*' -or $_.Name -like 'l14-restore-*' } |
    Where-Object { $_.LastWriteTime -lt (Get-Date).AddHours(-2) } |
    ForEach-Object {
      Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
      Write-Log "Removed a leftover from an earlier run that didn't finish: $($_.Name)"
    }
  if (-not (Test-Path -LiteralPath $cfg.outDir)) { New-Item -ItemType Directory -Force -Path $cfg.outDir | Out-Null }
  New-Item -ItemType Directory -Force -Path $work | Out-Null

  $db = Get-DbEnv -Config $cfg -Password (Read-Secret -Config $cfg -Name 'db-password')
  $serverVersion = (Invoke-Psql $db 'show server_version').Trim()
  $dumpVersion = ((Invoke-Tool -Exe $pgDump -ArgList @('--version')).Out).Trim()
  if ([int]($serverVersion.Split('.')[0]) -gt [int](($dumpVersion -replace '^\D+', '').Split('.')[0])) {
    throw "The server runs Postgres $serverVersion but this PC's pg_dump is '$dumpVersion'. Install the matching Postgres command-line tools (REBUILD.md, case (c))."
  }
  Write-Log "Database: Postgres $serverVersion; $dumpVersion."

  # 1. The database.
  Invoke-Tool -Exe $pgDumpAll -ArgList @('--roles-only', '--no-role-passwords', '-f', (Join-Path $work 'roles.sql')) -Env $db | Out-Null
  # The migration ledger's table too: a new project has no supabase_migrations
  # schema until the CLI first pushes, and data.sql fills it.
  Invoke-Tool -Exe $pgDump -ArgList @('--schema-only', '--schema=public', '--schema=supabase_migrations', '--quote-all-identifiers', '-f', (Join-Path $work 'schema.sql')) -Env $db | Out-Null
  $dataArgs = @('--data-only', '--schema=public', '--schema=auth', '--schema=storage', '--schema=supabase_migrations', '-f', (Join-Path $work 'data.sql'))
  foreach ($t in $excludeData) { $dataArgs += "--exclude-table-data=$t" }
  Invoke-Tool -Exe $pgDump -ArgList $dataArgs -Env $db | Out-Null

  # extras.sql: what lives outside the public schema but is ours.
  $ext = Invoke-Psql $db "select format('create extension if not exists %I with schema %I;', extname, extnamespace::regnamespace) from pg_extension where extname <> 'plpgsql' order by 1"
  $trg = Invoke-Psql $db "select pg_get_triggerdef(t.oid) || ';' from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid where c.relnamespace::regnamespace::text in ('auth', 'storage') and not t.tgisinternal and p.pronamespace::regnamespace::text = 'public' order by 1"
  $pol = Invoke-Psql $db "select format('create policy %I on %I.%I as %s for %s to %s%s%s;', policyname, schemaname, tablename, permissive, cmd, array_to_string(roles, ', '), coalesce(' using (' || qual || ')', ''), coalesce(' with check (' || with_check || ')', '')) from pg_policies where schemaname = 'storage' order by policyname"
  $cron = '-- (no pg_cron on this database)'
  if ((Invoke-Psql $db "select to_regclass('cron.job') is not null").Trim() -eq 't') {
    $cron = Invoke-Psql $db "select format('-- cron job %s at %s (UTC): re-create it as supabase/PAYMENT-PLANS-SETUP.md says', jobname, schedule) from cron.job order by jobname"
  }
  $extras = @(
    "-- extras.sql, from the off-site backup of $stamp (backup.ps1). Run after schema.sql.",
    '-- 1. Extensions', $ext, '',
    '-- 2. Triggers on platform tables that call our functions', $trg, '',
    '-- 3. Storage policies (the buckets themselves are rows in data.sql)', $pol, '',
    '-- 4. Scheduled jobs: names and times only (a job''s command can hold a secret)', $cron
  ) -join "`n"
  [IO.File]::WriteAllText((Join-Path $work 'extras.sql'), $extras, (New-Object Text.UTF8Encoding($false)))
  Write-Log 'Database dumped.'

  # 2. Storage, checked against storage.objects.
  $s3Env = @{
    S3_ENDPOINT = $cfg.s3Endpoint; S3_REGION = $cfg.s3Region
    S3_KEY_ID = (Read-Secret -Config $cfg -Name 's3-key-id'); S3_SECRET = (Read-Secret -Config $cfg -Name 's3-secret')
  }
  $node = Invoke-Tool -Exe $cfg.node -ArgList @((Join-Path $PSScriptRoot 'storage-download.mjs'), $work) -Env $s3Env
  Write-Log ($node.Out.Trim())
  $files = Get-Content -LiteralPath (Join-Path $work 'files-manifest.json') -Raw | ConvertFrom-Json
  $dbObjects = @{}
  foreach ($row in ((Invoke-Psql $db "select bucket_id || '|' || count(*) from storage.objects group by bucket_id") -split "`n" | Where-Object { $_ })) {
    $parts = $row.Trim().Split('|'); $dbObjects[$parts[0]] = [int]$parts[1]
  }
  foreach ($b in $dbObjects.Keys) {
    $got = 0
    if ($files.buckets.PSObject.Properties[$b]) { $got = [int]$files.buckets.$b.files }
    if ($got -ne $dbObjects[$b]) { throw "Storage bucket '$b' has $($dbObjects[$b]) objects in the database but $got were downloaded. Nothing was saved; try again, then check the S3 key." }
  }

  # 3. The manifest.
  $tables = Get-CopyCounts -Path (Join-Path $work 'data.sql')
  $dumps = [ordered]@{}
  foreach ($f in 'roles.sql', 'schema.sql', 'data.sql', 'extras.sql') { $dumps[$f] = Get-Sha256 (Join-Path $work $f) }
  $totalRows = 0; foreach ($v in $tables.Values) { $totalRows += $v }
  $manifest = [ordered]@{
    takenAt = (Get-Date).ToUniversalTime().ToString('o'); project = $cfg.projectRef; profile = $cfg.profile
    serverVersion = $serverVersion; pgDump = $dumpVersion; dumps = $dumps; tables = $tables
    buckets = $files.buckets; files = $files.files
  }
  ($manifest | ConvertTo-Json -Depth 6) | Set-Content -LiteralPath (Join-Path $work 'manifest.json') -Encoding UTF8
  $fileCount = @($files.files).Count
  Write-Log "Manifest: $($tables.Count) tables, $totalRows rows; $fileCount files."

  # 4. Pack and encrypt with the public key only.
  Invoke-Tool -Exe (Join-Path $env:SystemRoot 'System32\tar.exe') -ArgList @('-cf', $tarPath, '-C', $work, '.') | Out-Null
  $gpgHome = Join-Path $cfg.home 'gnupg-job'
  Start-GpgAgent -Config $cfg -GnupgHome $gpgHome
  $fpr = ((Invoke-Tool -Exe $cfg.gpg -ArgList @('--homedir', (ConvertTo-GpgPath $gpgHome), '--batch', '--with-colons', '--show-keys', (ConvertTo-GpgPath $cfg.publicKey))).Out -split "`n" |
    Where-Object { $_ -like 'fpr:*' } | Select-Object -First 1).Split(':')[9]
  # Encrypt only to the key on record (security review, 8 Dec 2026): a public
  # key file swapped by mistake or by malware would otherwise lock every new
  # backup to a key nobody in Bitwarden holds. The fingerprint comes from
  # config.json (keyFingerprint) or backup-key-fingerprint.txt (make-key.ps1
  # writes it; it is also in the Bitwarden note).
  $expected = $null
  if ($cfg.PSObject.Properties['keyFingerprint'] -and $cfg.keyFingerprint) { $expected = [string]$cfg.keyFingerprint }
  else {
    $fprFile = Join-Path $cfg.home 'backup-key-fingerprint.txt'
    if (Test-Path -LiteralPath $fprFile) { $expected = (Get-Content -LiteralPath $fprFile -Raw).Trim() }
  }
  if (-not $expected) { throw "No key fingerprint on record. Put the fingerprint from the Bitwarden note 'Luke 14 website backup private key' into $(Join-Path $cfg.home 'backup-key-fingerprint.txt')." }
  if (($expected -replace '\s', '').ToUpperInvariant() -ne $fpr.ToUpperInvariant()) {
    throw "The backup public key ($fpr) is not the key on record ($expected). Nothing was saved. If the key was changed on purpose, update backup-key-fingerprint.txt; otherwise copy backup-public-key.asc back from the backup folder."
  }
  Invoke-Tool -Exe $cfg.gpg -ArgList @('--homedir', (ConvertTo-GpgPath $gpgHome), '--batch', '--yes', '--trust-model', 'always',
    '--recipient-file', (ConvertTo-GpgPath $cfg.publicKey), '--output', (ConvertTo-GpgPath $encTmp), '--encrypt', (ConvertTo-GpgPath $tarPath)) | Out-Null
  $bytes = (Get-Item -LiteralPath $encTmp).Length
  if ($bytes -lt 1024) { throw "The encrypted file is only $bytes bytes; something went wrong. Nothing was saved." }

  # 5. Into the SharePoint folder (synced by OneDrive), under the day's name.
  $name = "l14-backup-$stamp.tar.gpg"; $n = 2
  while (Test-Path -LiteralPath (Join-Path $cfg.outDir $name)) { $name = "l14-backup-$stamp-$n.tar.gpg"; $n++ }
  $final = Join-Path $cfg.outDir $name
  Move-Item -LiteralPath $encTmp -Destination $final
  $sha = Get-Sha256 $final
  Copy-Item -LiteralPath $cfg.publicKey -Destination (Join-Path $cfg.outDir 'backup-public-key.asc') -Force
  Write-Log "Saved $name ($bytes bytes, sha256 $sha, key $fpr)."

  if (-not $NoPrune) {
    # Keep the newest keepWeekly files, and the first file of each of the last
    # keepMonthly months; delete the rest (SharePoint keeps them 93 days in its
    # recycle bin).
    $all = @(Get-ChildItem -LiteralPath $cfg.outDir -Filter 'l14-backup-*.tar.gpg' | Sort-Object Name -Descending)
    $keep = @{}
    $all | Select-Object -First ([int]$cfg.keepWeekly) | ForEach-Object { $keep[$_.Name] = $true }
    $all | Group-Object { $_.Name.Substring(11, 7) } | Sort-Object Name -Descending | Select-Object -First ([int]$cfg.keepMonthly) |
      ForEach-Object { $keep[($_.Group | Sort-Object Name | Select-Object -First 1).Name] = $true }
    $keep[$name] = $true
    foreach ($f in $all) {
      if (-not $keep.ContainsKey($f.Name)) { Remove-Item -LiteralPath $f.FullName -Force; Write-Log "Pruned $($f.Name)." }
    }
  }

  # 6. The row the staff Overview reads.
  if ($cfg.recordRun -and -not $NoRecord) {
    $counts = [ordered]@{ tables = $tables.Count; rows = $totalRows; files = $fileCount; usersRows = $(if ($tables.Contains('auth.users')) { $tables['auth.users'] } else { 0 }) }
    $sqlFile = Join-Path $work 'record.sql'
    "insert into public.offsite_backups (file_name, bytes, sha256, counts, key_fingerprint) values (:'fn', :bytes, :'sha', :'counts'::jsonb, :'fpr');" |
      Set-Content -LiteralPath $sqlFile -Encoding ASCII
    Invoke-Tool -Exe $psql -ArgList @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '-v', "fn=$name", '-v', "bytes=$bytes", '-v', "sha=$sha",
      '-v', ("counts=" + ($counts | ConvertTo-Json -Compress)), '-v', "fpr=$fpr", '-f', $sqlFile) -Env $db | Out-Null
    Write-Log 'Recorded in public.offsite_backups.'
  }

  @{ ok = $true; at = (Get-Date).ToString('o'); file = $name; bytes = $bytes; tables = $tables.Count; rows = $totalRows; files = $fileCount } |
    ConvertTo-Json | Set-Content -LiteralPath (Join-Path $cfg.home 'last-run.json') -Encoding UTF8
  Write-Log "Done: $name, $($tables.Count) tables, $totalRows rows, $fileCount files."
  $exitCode = 0
} catch {
  $msg = $_.Exception.Message
  Write-Log "FAILED: $msg"
  Write-Log ("  at line {0}: {1}" -f $_.InvocationInfo.ScriptLineNumber, $_.InvocationInfo.Line.Trim())
  @{ ok = $false; at = (Get-Date).ToString('o'); error = $msg } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $cfg.home 'last-run.json') -Encoding UTF8
  Show-Toast -Title 'Luke 14 backup failed' -Text "$msg (log: $log)"
  $exitCode = 1
} finally {
  if ($gpgHome) { Stop-GpgAgent -Config $cfg -GnupgHome $gpgHome }
  foreach ($p in @($work, $tarPath, $encTmp)) {
    if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue }
  }
}
exit $exitCode
