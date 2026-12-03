# Installs the fork-runtime archive on a Windows machine and restarts the "T3 Code" task on it:
#   scp install-runtime.ps1 <host>:install-runtime.ps1
#   ssh <host> 'powershell -NoProfile -ExecutionPolicy Bypass -File install-runtime.ps1 [-Version <commit12>]'
# ~\.t3\service.cmd runs ~\.t3\fork-runtime\current\t3.exe; current is a junction this script moves.
# On a failed /health it goes back to the previous runtime; on success it deletes every other runtime.
# The last line is "[runtime] succeeded|failed: ...".
param([string]$Version = '', [string]$Rate = '4M')
$ErrorActionPreference = 'Stop'
function Done($ok, $msg) { Write-Output "[runtime] $(if ($ok) {'succeeded'} else {'failed'}): $msg"; exit ([int](-not $ok)) }
$root = "$env:USERPROFILE\.t3\fork-runtime"
$current = "$root\current"
$key = 'win32-x64'

function Stop-T3 {
  Stop-ScheduledTask -TaskName 'T3 Code'
  # Stop-ScheduledTask ends cmd.exe but leaves the server running.
  $listener = Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort 3773 -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $listener) { return }
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
  if ($proc.CommandLine -notmatch '\\\.t3\\fork-runtime\\|\\Projects\\T3\\t3code\\apps\\server\\dist\\bin\.mjs') {
    throw "127.0.0.1:3773 is held by something else: $($proc.CommandLine)"
  }
  Stop-Process -Id $proc.ProcessId -Force
  Wait-Process -Id $proc.ProcessId -Timeout 30 -ErrorAction SilentlyContinue
}
function Start-T3 {
  Start-ScheduledTask -TaskName 'T3 Code'
  foreach ($i in 1..60) {
    try { if ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:3773/health).StatusCode -eq 200) { return $true } } catch {}
    Start-Sleep 2
  }
  $false
}
function Set-Current($target) {
  if (Test-Path $current) { cmd /c rmdir "$current" | Out-Null }
  New-Item -ItemType Junction -Path $current -Target $target | Out-Null
}

try {
  $release = Invoke-RestMethod -UseBasicParsing https://api.github.com/repos/christinoleo/t3code/releases/tags/fork-runtime
  $pattern = if ($Version) { "^t3-$Version-$key\.zip$" } else { "^t3-[0-9a-f]+-$key\.zip$" }
  $asset = $release.assets | Where-Object { $_.name -match $pattern } | Select-Object -First 1
  if (-not $asset) { Done $false "fork-runtime has no $key archive$(if ($Version) {" for $Version"}) (is the Fork runtime workflow still running?)" }
  $name = $asset.name -replace '\.zip$', ''
  $ver = $name -replace '^t3-', '' -replace "-$key$", ''
  $dest = "$root\$ver"

  New-Item -ItemType Directory -Force $root | Out-Null
  if (-not (Test-Path "$dest\t3.exe")) {
    $tmp = "$root\.download-$PID"
    New-Item -ItemType Directory -Force $tmp | Out-Null
    curl.exe -fsSL --retry 3 --limit-rate $Rate -o "$tmp\archive.zip" $asset.browser_download_url
    if ($LASTEXITCODE) { Done $false "download of $($asset.name) failed" }
    & "$env:SystemRoot\System32\tar.exe" -xf "$tmp\archive.zip" -C $tmp
    if ($LASTEXITCODE) { Done $false "unpacking $($asset.name) failed" }
    if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
    Move-Item "$tmp\$name" $dest
    Remove-Item -Recurse -Force $tmp
  }

  $previous = if (Test-Path $current) { (Get-Item $current).Target | Select-Object -First 1 } else { $null }
  Stop-T3
  Set-Current $dest
  if (-not (Start-T3)) {
    if ($previous -and $previous -ne $dest -and (Test-Path "$previous\t3.exe")) {
      Stop-T3; Set-Current $previous; Start-T3 | Out-Null
      Done $false "$ver did not answer /health in 120s; back on $(Split-Path $previous -Leaf)"
    }
    Done $false "$ver did not answer /health in 120s; see ~\.t3\userdata\logs\service-stdout.log"
  }
  Get-ChildItem $root -Force | Where-Object { $_.Name -ne 'current' -and $_.Name -ne $ver } | Remove-Item -Recurse -Force
  Done $true "$ver ($key)"
} catch { Done $false $_.Exception.Message }
