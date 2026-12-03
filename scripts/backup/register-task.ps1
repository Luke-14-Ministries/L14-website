<#
  Register (or re-register) the weekly Windows task for the off-site backup
  (3 Dec 2026; REBUILD.md). Run it in your own terminal; no administrator
  rights needed.

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\backup\register-task.ps1 [-Day Sunday] [-At 19:00]

  The task "Luke 14 website off-site backup" runs backup.ps1 from the main
  checkout (C:\dev\luke14\website) as you, only while you are signed in (the
  saved secrets are tied to your Windows sign-in), with these settings:
    - weekly, on -Day at -At (PC time);
    - if the PC was off or asleep then, as soon as possible afterwards;
    - only with a network connection; stopped after an hour.
  Prints the next run time.
#>
[CmdletBinding()]
param(
  [ValidateSet('Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday')][string]$Day = 'Sunday',
  [string]$At = '19:00',
  [string]$Script = 'C:\dev\luke14\website\scripts\backup\backup.ps1'
)
$ErrorActionPreference = 'Stop'
$name = 'Luke 14 website off-site backup'
if (-not (Test-Path -LiteralPath $Script)) { throw "Not found: $Script. Pull the repository in C:\dev\luke14\website first." }

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Script`""
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek $Day -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 1) -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
  -Description 'Weekly encrypted off-site backup of the Luke 14 website database and storage. REBUILD.md in the repository.' -Force | Out-Null
$info = Get-ScheduledTaskInfo -TaskName $name
Write-Host "Task '$name' registered. Next run: $($info.NextRunTime)" -ForegroundColor Green
