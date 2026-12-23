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
  [string]$Root = (Join-Path $env:APPDATA "Tencent\Marvis")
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

# 1) beacon database (main + WAL)
Get-ChildItem (Join-Path $Root "db") -Filter "bc_*.db*" | ForEach-Object { Scan-File $_.FullName }
# 2) Electron Cookies (qimei36=...)
Scan-File (Join-Path $Root "electron_data\Network\Cookies")
# 3) fallback: small json/log/ldb files under the client data folder
Get-ChildItem $Root -Recurse -File -ErrorAction SilentlyContinue |
  Where-Object { $_.Length -lt 20000000 -and ($_.Extension -in @(".json", ".log", ".txt", ".ldb")) } |
  ForEach-Object { Scan-File $_.FullName }

if ($found.Count -eq 0) {
  Write-Output "NOT FOUND: no qimei36 under $Root. Start the official Marvis client, sign in, send a message, then run again."
  exit 1
}
Write-Output "# qimei36 (set as MARVIS_QIMEI36):"
$found.Keys | Sort-Object | ForEach-Object { Write-Output $_ }
