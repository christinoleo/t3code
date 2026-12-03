# Installs a t3 runtime archive on a Windows machine and restarts the "T3 Code" task on it:
#   powershell -NoProfile -ExecutionPolicy Bypass -File install-runtime.ps1 -Archive <dir>\t3-<commit12>-win32-x64.zip
# deploy-runtime.sh copies the archive here and runs this. It unpacks at idle priority.
# ~\.t3\service.cmd runs ~\.t3\fork-runtime\current\t3.exe; current is a junction this script moves.
# On a failed /health it goes back to the previous runtime; on success it deletes every other runtime.
# The last line is "[runtime] succeeded|failed: ...".
param([Parameter(Mandatory)][string]$Archive)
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
  # tar.exe inherits this, and the "T3 Code" task does not.
  (Get-Process -Id $PID).PriorityClass = 'Idle'
  if (-not (Test-Path -PathType Leaf $Archive)) { Done $false "no archive at '$Archive'" }
  $name = (Split-Path $Archive -Leaf) -replace '\.zip$', ''
  if ($name -notmatch "^t3-([0-9a-f]+)-$key$") { Done $false "$(Split-Path $Archive -Leaf) is not a $key archive" }
  $ver = $Matches[1]
  $dest = "$root\$ver"
  # Without this the restart below would bring back whatever the task runs and still pass /health.
  if ((Get-Content "$env:USERPROFILE\.t3\service.cmd" -Raw) -notmatch '\\\.t3\\fork-runtime\\current\\t3\.exe') {
    Done $false "~\.t3\service.cmd does not run ~\.t3\fork-runtime\current\t3.exe; move it off the source build first (update-t3 skill)"
  }

  New-Item -ItemType Directory -Force $root | Out-Null
  if (-not (Test-Path "$dest\t3.exe")) {
    $tmp = "$root\.unpack-$PID"
    New-Item -ItemType Directory -Force $tmp | Out-Null
    & "$env:SystemRoot\System32\tar.exe" -xf $Archive -C $tmp
    if ($LASTEXITCODE) { Done $false "unpacking $(Split-Path $Archive -Leaf) failed" }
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
