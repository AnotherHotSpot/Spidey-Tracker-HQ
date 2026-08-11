# Auto-restart HQ's Electron app after Claude edits its source. Launched
# (detached) by a Claude Code Stop hook when the dirty marker is present — see
# the eye-root .claude/settings.json. Design guarantees:
#   - BUILD-FIRST: a failed build leaves the running app untouched (no downtime).
#   - TARGETED: only kills Electron whose exe lives under THIS repo's
#     node_modules (VS Code/Slack/etc. run as differently-named processes and are
#     never touched).
#   - LOCKED: concurrent restarts are skipped.
#   Manual use:
#     powershell -NoProfile -File scripts\restart-app.ps1
#     powershell -NoProfile -File scripts\restart-app.ps1 -DryRun   # report only
param([switch]$DryRun)
$ErrorActionPreference = 'SilentlyContinue'
$root   = Split-Path -Parent $PSScriptRoot            # ...\hq
$port   = if ($env:PORT) { [int]$env:PORT } else { 8787 }
$log    = Join-Path $root 'data\autorestart.log'
$lock   = Join-Path $root 'scripts\.autorestart.lock'
$marker = Join-Path $root 'data\.autorestart-dirty'
$eDir   = Join-Path $root 'node_modules\electron'

function Note($m) {
  $line = '[{0}] {1}' -f (Get-Date -Format o), $m
  try { Add-Content -Path $log -Value $line -Encoding utf8 } catch {}
  Write-Host $line
}
function HqElectron { Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.CommandLine -like "*$eDir*" } }
function PortPids   { Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique }

if ($DryRun) {
  Note ('DRY RUN: marker present={0}; HQ electron procs={1}; port {2} pids=[{3}]' -f (Test-Path $marker), (@(HqElectron).Count), $port, ((@(PortPids)) -join ','))
  exit 0
}

if (-not (Test-Path $marker)) { exit 0 }              # nothing changed this batch
# The marker is NOT cleared here. It used to be, which meant a failed build
# consumed it: the next Stop found nothing to do and silently no-opped, leaving
# the app on a stale build while the log and the port check both looked healthy.
# It is cleared only once a build has actually succeeded (below), so a red build
# leaves the work still pending and the next run retries it.

if ((Test-Path $lock) -and ((New-TimeSpan -Start (Get-Item $lock).LastWriteTime -End (Get-Date)).TotalMinutes -lt 5)) {
  Note 'another restart already in progress — skip'; exit 0
}
Set-Content -Path $lock -Value $PID -Encoding ascii

try {
  # BUILD FIRST — backend code is bundled into the Next build, so a rebuild is
  # required for changes to take effect; and a broken build must not kill the app.
  Note 'HQ changed — building…'
  Push-Location $root
  & npm.cmd run build *> $null
  $ok = ($LASTEXITCODE -eq 0)
  Pop-Location
  if (-not $ok) { Note 'BUILD FAILED — app untouched; marker kept so the next run retries.'; exit 1 }
  # Only now is the batch genuinely handled.
  Remove-Item $marker -Force -ErrorAction SilentlyContinue
  Note 'build ok — swapping the app'

  # Kill HQ's Electron (its tree, which includes the spawned server child), then
  # anything still holding the port.
  foreach ($p in @(HqElectron)) { taskkill /PID $p.ProcessId /T /F 2>$null | Out-Null }
  foreach ($procId in @(PortPids)) { taskkill /PID $procId /T /F 2>$null | Out-Null }
  for ($i = 0; $i -lt 50; $i++) { if (-not (@(PortPids))) { break }; Start-Sleep -Milliseconds 200 }

  # Relaunch the app, detached so it survives this script. app:dev = electron
  # electron/main.js; .next already rebuilt above, so it won't build again.
  Start-Process -FilePath 'npm.cmd' -ArgumentList 'run','app:dev' -WorkingDirectory $root -WindowStyle Hidden
  Note 'relaunched HQ (npm run app:dev)'
} finally {
  Remove-Item $lock -Force -ErrorAction SilentlyContinue
}
