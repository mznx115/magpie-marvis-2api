# Called by Windows Task Scheduler: sync SERVED_BY_SLOT to the current upstream
# model names, and restart the magpie service when something changed.
# Pure ASCII on purpose: Windows PowerShell 5.1 reads .ps1 as ANSI.
param(
  [string]$Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
)

$log = Join-Path $env:TEMP "marvis-sync-served.log"

Push-Location $Root
try {
  $out = & node "scripts\sync-served.mjs" --write 2>&1 | Out-String
} catch {
  $out = "ERR: " + $_.Exception.Message
} finally {
  Pop-Location
}

Add-Content -Path $log -Value ("=== " + (Get-Date -Format "yyyy-MM-dd HH:mm:ss") + " ===")
Add-Content -Path $log -Value $out

if ($out -match "SYNC_WRITTEN") {
  $svc = Get-Service | Where-Object { $_.Name -match 'magpie' -or $_.DisplayName -match 'magpie' } | Select-Object -First 1
  if ($svc) {
    Restart-Service -Name $svc.Name -Force
    Add-Content -Path $log -Value ("changed -> restarted service " + $svc.Name)
  } else {
    Add-Content -Path $log -Value "changed but no magpie service found"
  }
} else {
  Add-Content -Path $log -Value "nochange"
}
