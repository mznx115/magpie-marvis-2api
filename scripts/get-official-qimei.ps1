# get-official-qimei.ps1 - read the qimei36 that the official Marvis client uses.
#
# Usage (normal PowerShell window, admin not required):
#   powershell -ExecutionPolicy Bypass -File scripts\get-official-qimei.ps1
#
# Output: the 36-hex qimei36 (usually one value). Put it into the
# MARVIS_QIMEI36 environment variable (see README "fixed device").
#
# Where it comes from: the official client stores its device fingerprint in the
# beacon database
#   %APPDATA%\Tencent\Marvis\db\bc_0WIN06Y06DKV1IUQ_0e.db (and -wal)
# as event JSON ("q36":"...", "A153":"...") and in the cookie (qimei36=...).

param(
  [string[]]$Root
)

$ErrorActionPreference = "SilentlyContinue"
$found = @{}

function Scan-File([string]$path) {
  if (-not (Test-Path -LiteralPath $path)) { return }
  try {
    # the client keeps these files open: open with FileShare.ReadWrite, not ReadAllBytes
    $fs = [System.IO.File]::Open($path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    $ms = New-Object System.IO.MemoryStream
    $fs.CopyTo($ms)
    $fs.Close()
    $bytes = $ms.ToArray()
    $text = [System.Text.Encoding]::ASCII.GetString($bytes)
    foreach ($m in [regex]::Matches($text, '"q36"\s*:\s*"([0-9a-fA-F]{36})"')) { $found[$m.Groups[1].Value.ToLower()] = 1 }
    foreach ($m in [regex]::Matches($text, '"A153"\s*:\s*"([0-9a-fA-F]{36})"')) { $found[$m.Groups[1].Value.ToLower()] = 1 }
    foreach ($m in [regex]::Matches($text, 'qimei36=([0-9a-fA-F]{36})')) { $found[$m.Groups[1].Value.ToLower()] = 1 }
  } catch { }
}

# Auto-discover install/data folders (Marvis is not always installed on C:):
#   %APPDATA%\Tencent\Marvis, %LOCALAPPDATA%\Tencent\Marvis, uninstall registry entries,
#   and common install dirs on every drive (X:\Program Files\Tencent\Marvis, ...).
if (-not $Root -or $Root.Count -eq 0) {
  $cand = @()
  if ($env:APPDATA) { $cand += (Join-Path $env:APPDATA "Tencent\Marvis") }
  if ($env:LOCALAPPDATA) { $cand += (Join-Path $env:LOCALAPPDATA "Tencent\Marvis") }
  if ($env:MARVIS_CLIENT_DIR) { $cand += $env:MARVIS_CLIENT_DIR }
  $unKeys = @("HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall", "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall")
  foreach ($k in $unKeys) {
    Get-ChildItem $k -ErrorAction SilentlyContinue | ForEach-Object {
      $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
      if ($p -and ([string]$p.DisplayName -match "Marvis")) {
        foreach ($s in @($p.InstallLocation, $p.DisplayIcon, $p.UninstallString)) {
          if ($s) {
            $m = [regex]::Match([string]$s, '([A-Za-z]:\\[^"]+?)\\')
            if ($m.Success) {
              $d = $m.Groups[1].Value
              if ($d -match "Marvis") { $cand += $d }
            }
          }
        }
      }
    }
  }
  foreach ($drv in [System.IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq "Fixed" }) {
    foreach ($rel in @("Program Files\Tencent\Marvis","Program Files (x86)\Tencent\Marvis","Tencent\Marvis","Apps\Tencent\Marvis")) {
      $cand += (Join-Path $drv.Name $rel)
    }
  }
  $Root = @($cand | Select-Object -Unique | Where-Object { Test-Path -LiteralPath $_ })
}
if (-not $Root -or $Root.Count -eq 0) {
  Write-Output "NOT FOUND: no Marvis client folder found (checked APPDATA, registry, common install dirs)."
  exit 1
}

foreach ($r in $Root) {
  # 1) beacon database (main + WAL)
  Get-ChildItem (Join-Path $r "db") -Filter "bc_*.db*" -ErrorAction SilentlyContinue | ForEach-Object { Scan-File $_.FullName }
  # 2) Electron Cookies (qimei36=...)
  Scan-File (Join-Path $r "electron_data\Network\Cookies")
  # 3) fallback: small json/log/ldb files under the client data folder
  Get-ChildItem $r -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Length -lt 20000000 -and ($_.Extension -in @(".json", ".log", ".txt", ".ldb")) } |
    ForEach-Object { Scan-File $_.FullName }
}

if ($found.Count -eq 0) {
  Write-Output "NOT FOUND: no qimei36 found. Start the official Marvis client, sign in, send a message, then run again."
  exit 1
}
Write-Output "# qimei36 (set as MARVIS_QIMEI36):"
$found.Keys | Sort-Object | ForEach-Object { Write-Output $_ }
