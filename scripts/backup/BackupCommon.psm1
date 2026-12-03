# Shared helpers for the off-site backup scripts (3 Dec 2026; REBUILD.md).
# Windows PowerShell 5.1. ASCII only (5.1 reads a file without a BOM as ANSI).
#
#   Get-BackupConfig   settings: defaults for the live project, overridden by
#                      a config.json (non-secret: hosts, folders, paths).
#   Read-Secret        a secret saved by set-secrets.ps1 (Windows DPAPI: only
#                      this Windows user on this PC can read it).
#   Write-Secret       saves one; the file's ACL is narrowed to this user.
#   Invoke-Tool        runs a program, secrets passed in environment
#                      variables or on standard input, never on the command
#                      line; throws with the program's own error text.
#   Write-Log          one line to the run's log (never a secret).
#   Show-Toast         a Windows notification (used when a run fails).
#   Get-Sha256         a file's SHA-256, lowercase hex.
#   Get-CopyCounts     rows per table in a pg_dump data file (its COPY blocks).
#   ConvertTo-GpgPath  a Windows path in the form Git's gpg needs (/c/...).
#   Start-GpgAgent / Stop-GpgAgent   run gpg's agent detached (see below).

Set-StrictMode -Version 2.0

$script:LogFile = $null

function Get-BackupConfig {
  param([string]$ConfigFile)
  $base = Join-Path $env:LOCALAPPDATA 'L14Backup'
  $cfg = [ordered]@{
    profile     = 'live'
    home        = $base
    pgBin       = 'C:\Program Files\PostgreSQL\17\bin'
    gpg         = 'C:\Program Files\Git\usr\bin\gpg.exe'
    gpgconf     = 'C:\Program Files\Git\usr\bin\gpgconf.exe'
    node        = 'node'
    dbHost      = 'aws-0-us-east-1.pooler.supabase.com'
    dbPort      = 5432
    dbName      = 'postgres'
    dbUser      = 'postgres.nnbcxqxwkivadzognpno'
    dbSslMode   = 'require'
    projectRef  = 'nnbcxqxwkivadzognpno'
    s3Endpoint  = 'https://nnbcxqxwkivadzognpno.storage.supabase.co/storage/v1/s3'
    s3Region    = 'us-east-1'
    outDir      = Join-Path $env:USERPROFILE 'OneDrive - Luke 14 Ministries\Luke 14 Ministries Team Site - Website\Website Backups (encrypted)'
    publicKey   = Join-Path $base 'backup-public.asc'
    recordRun   = $true
    keepWeekly  = 8
    keepMonthly = 12
  }
  if (-not $ConfigFile) { $ConfigFile = Join-Path $base 'config.json' }
  if (Test-Path -LiteralPath $ConfigFile) {
    $over = Get-Content -LiteralPath $ConfigFile -Raw | ConvertFrom-Json
    foreach ($p in $over.PSObject.Properties) { $cfg[$p.Name] = $p.Value }
    if (-not $over.PSObject.Properties['publicKey']) { $cfg.publicKey = Join-Path $cfg.home 'backup-public.asc' }
  }
  $cfg.secretDir = Join-Path $cfg.home 'secrets'
  $cfg.logDir = Join-Path $cfg.home 'logs'
  return [pscustomobject]$cfg
}

function Read-Secret {
  param([Parameter(Mandatory)]$Config, [Parameter(Mandatory)][string]$Name)
  $p = Join-Path $Config.secretDir "$Name.dpapi"
  if (-not (Test-Path -LiteralPath $p)) {
    throw "The saved secret '$Name' is missing. Run scripts\backup\set-secrets.ps1 in your own terminal."
  }
  $ss = (Get-Content -LiteralPath $p -Raw).Trim() | ConvertTo-SecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

function Write-Secret {
  param([Parameter(Mandatory)]$Config, [Parameter(Mandatory)][string]$Name, [Parameter(Mandatory)][securestring]$Value)
  New-Item -ItemType Directory -Force -Path $Config.secretDir | Out-Null
  $p = Join-Path $Config.secretDir "$Name.dpapi"
  ($Value | ConvertFrom-SecureString) | Set-Content -LiteralPath $p -Encoding ASCII
  # Only this user (and SYSTEM) may open it; DPAPI already ties it to this user.
  & icacls.exe $p /inheritance:r /grant:r "$($env:USERNAME):(R,W)" "SYSTEM:(R)" | Out-Null
}

function ConvertTo-ArgString {
  param([string[]]$ArgList)
  ($ArgList | ForEach-Object {
    if ($_ -eq '') { '""' }
    elseif ($_ -notmatch '[\s"]') { $_ }
    else { '"' + (($_ -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"' }
  }) -join ' '
}

function Invoke-Tool {
  param(
    [Parameter(Mandatory)][string]$Exe,
    [string[]]$ArgList = @(),
    [hashtable]$Env = @{},
    [string]$StdIn = $null,
    [string]$StdOutFile = $null,
    [switch]$AllowFail
  )
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $Exe
  $psi.Arguments = ConvertTo-ArgString $ArgList
  $psi.UseShellExecute = $false
  $psi.RedirectStandardError = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardInput = $true
  $psi.CreateNoWindow = $true
  foreach ($k in $Env.Keys) { $psi.EnvironmentVariables[$k] = [string]$Env[$k] }
  $p = [System.Diagnostics.Process]::Start($psi)
  $errTask = $p.StandardError.ReadToEndAsync()
  if ($null -ne $StdIn) { $p.StandardInput.Write($StdIn) }
  $p.StandardInput.Close()
  $out = ''
  if ($StdOutFile) {
    $fs = [IO.File]::Create($StdOutFile)
    try { $p.StandardOutput.BaseStream.CopyTo($fs) } finally { $fs.Close() }
  } else {
    $out = $p.StandardOutput.ReadToEnd()
  }
  $p.WaitForExit()
  $err = $errTask.Result
  $name = [IO.Path]::GetFileName($Exe)
  if ($p.ExitCode -ne 0 -and -not $AllowFail) {
    throw "$name failed (exit $($p.ExitCode)): $($err.Trim())"
  }
  return [pscustomobject]@{ ExitCode = $p.ExitCode; Out = $out; Err = $err }
}

function Start-Log {
  param([Parameter(Mandatory)]$Config, [Parameter(Mandatory)][string]$Prefix)
  New-Item -ItemType Directory -Force -Path $Config.logDir | Out-Null
  $script:LogFile = Join-Path $Config.logDir ("{0}-{1}.log" -f $Prefix, (Get-Date -Format 'yyyy-MM-dd_HHmmss'))
  # Keep the newest 30 logs of this kind.
  Get-ChildItem -LiteralPath $Config.logDir -Filter "$Prefix-*.log" | Sort-Object Name -Descending |
    Select-Object -Skip 30 | Remove-Item -Force -ErrorAction SilentlyContinue
  return $script:LogFile
}

function Write-Log {
  param([string]$Message)
  $line = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  Write-Host $line
  if ($script:LogFile) { Add-Content -LiteralPath $script:LogFile -Value $line -Encoding UTF8 }
}

function Show-Toast {
  param([string]$Title, [string]$Text)
  try {
    [void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
    $t = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
    $n = $t.GetElementsByTagName('text')
    [void]$n.Item(0).AppendChild($t.CreateTextNode($Title))
    [void]$n.Item(1).AppendChild($t.CreateTextNode($Text))
    $appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show([Windows.UI.Notifications.ToastNotification]::new($t))
  } catch {
    # A notification is a courtesy; the log and the Overview line still tell.
  }
}

function Get-Sha256 {
  param([Parameter(Mandatory)][string]$Path)
  (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

# Rows per table in a plain pg_dump data file: each "COPY schema.table (...)
# FROM stdin;" block, up to its "\." line. These are the counts of what was
# dumped, so a restore can be checked against them exactly.
function Get-CopyCounts {
  param([Parameter(Mandatory)][string]$Path)
  $counts = [ordered]@{}
  $reader = New-Object IO.StreamReader($Path, [Text.Encoding]::UTF8)
  try {
    $current = $null
    while ($null -ne ($line = $reader.ReadLine())) {
      if ($null -eq $current) {
        if ($line -match '^COPY ([^ ]+) \(.*\) FROM stdin;$') {
          $current = $Matches[1] -replace '"', ''
          $counts[$current] = 0
        }
      } elseif ($line -eq '\.') {
        $current = $null
      } else {
        $counts[$current]++
      }
    }
  } finally { $reader.Close() }
  return $counts
}

# Git for Windows' gpg is an MSYS program: it needs /c/Users/... paths (a
# C:/ or C:\ home directory leaves it unable to start its agent).
function ConvertTo-GpgPath {
  param([Parameter(Mandatory)][string]$Path)
  $full = [IO.Path]::GetFullPath($Path)
  '/' + $full.Substring(0, 1).ToLowerInvariant() + $full.Substring(2).Replace([string][char]92, '/')
}

# gpg starts a gpg-agent in the background, and an agent started by a gpg
# whose output is being read keeps that pipe open, so the caller waits for
# ever (found 3 Dec 2026). Start the agent first, detached (Start-Process: no
# shared pipes), so gpg finds it running; stop it when done.
function Start-GpgAgent {
  param([Parameter(Mandatory)]$Config, [Parameter(Mandatory)][string]$GnupgHome)
  New-Item -ItemType Directory -Force -Path $GnupgHome | Out-Null
  # Not -Wait: Windows PowerShell's -Wait also waits for child processes, and
  # the agent is a child that stays.
  $p = Start-Process -FilePath $Config.gpgconf -ArgumentList @('--homedir', (ConvertTo-GpgPath $GnupgHome), '--launch', 'gpg-agent') -WindowStyle Hidden -PassThru
  if (-not $p.WaitForExit(30000)) { throw 'gpg-agent did not start within 30 seconds.' }
}

function Stop-GpgAgent {
  param([Parameter(Mandatory)]$Config, [Parameter(Mandatory)][string]$GnupgHome)
  if (Test-Path -LiteralPath $GnupgHome) {
    $p = Start-Process -FilePath $Config.gpgconf -ArgumentList @('--homedir', (ConvertTo-GpgPath $GnupgHome), '--kill', 'gpg-agent') -WindowStyle Hidden -PassThru
    [void]$p.WaitForExit(30000)
  }
}

function Get-DbEnv {
  param([Parameter(Mandatory)]$Config, [Parameter(Mandatory)][string]$Password)
  @{
    PGHOST = $Config.dbHost; PGPORT = $Config.dbPort; PGDATABASE = $Config.dbName
    PGUSER = $Config.dbUser; PGSSLMODE = $Config.dbSslMode; PGPASSWORD = $Password
    PGCONNECT_TIMEOUT = '20'; PGAPPNAME = 'l14-offsite-backup'
  }
}

Export-ModuleMember -Function Get-BackupConfig, Read-Secret, Write-Secret, Invoke-Tool, Start-Log, Write-Log, Show-Toast, Get-Sha256, Get-CopyCounts, Get-DbEnv, ConvertTo-ArgString, ConvertTo-GpgPath, Start-GpgAgent, Stop-GpgAgent
