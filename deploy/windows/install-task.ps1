# Register the daily Windows scheduled tasks for marvis-sync-served.ps1
# (default: 06:30 and 18:30). Run in an elevated PowerShell.
param(
  [string]$Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path,
  [string[]]$Times = @("06:30", "18:30")
)

$script = Join-Path $PSScriptRoot "marvis-sync-served.ps1"

foreach ($t in $Times) {
  $name = "MarvisSyncServed_" + ($t -replace ":", "")
  $arg = '-NoProfile -ExecutionPolicy Bypass -File "' + $script + '" -Root "' + $Root + '"'
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $arg
  $trigger = New-ScheduledTaskTrigger -Daily -At $t
  Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger `
    -Description "Marvis: sync upstream served model names" -Force | Out-Null
  Write-Host ("registered " + $name + " at " + $t)
}
