# HQ bootstrap - Windows, run from inside a clone.
#   powershell -ExecutionPolicy Bypass -File setup.ps1
#
# Checks that this machine's Node can actually run HQ, offers winget if it
# can't, installs dependencies, builds, sets up the brain you picked, and opens
# the app. Safe to re-run any time.
#
# Skip the brain question with $env:HQ_BRAIN = 'none'|'claude'|'ollama'|
# 'endpoint' ($env:HQ_MODE = 'lite'|'full' still works).
#
# KEEP THIS FILE PURE ASCII - see the note at the top of install.ps1.
$ErrorActionPreference = 'Stop'

$script:Step = 0
function Show-Step($text) {
    $script:Step++
    Write-Host ''
    Write-Host ("  [{0}/5] " -f $script:Step) -NoNewline -ForegroundColor DarkGray
    Write-Host $text -ForegroundColor White
}
function Show-Muted($text) { Write-Host "        $text" -ForegroundColor DarkGray }
function Show-Good($text)  { Write-Host "        $text" -ForegroundColor Green }
function Show-Warn($text)  { Write-Host "        $text" -ForegroundColor Yellow }
function Stop-Setup($text) {
    Write-Host ''
    Write-Host "  X  $text" -ForegroundColor Red
    Write-Host ''
    exit 1
}

# What HQ needs is not a version number but a working node:sqlite - see the
# long note in install.ps1. Node 24 LTS is the recommendation; 22.16+ works too.
function Test-NodeOk {
    try {
        $probe = & node -e "try { const {DatabaseSync} = require('node:sqlite'); const d = new DatabaseSync(':memory:'); d.exec('CREATE TABLE t(a)'); d.close(); console.log('ok'); } catch (e) { console.log('no'); }"
        return ($probe -join '') -match 'ok'
    } catch { return $false }
}

Write-Host ''
Write-Host '  HQ setup' -ForegroundColor White
Write-Host '  --------' -ForegroundColor DarkGray

Show-Step 'Checking Node.js'
if (Test-NodeOk) {
    Show-Good "Node $(& node --version) can run HQ."
} else {
    $have = $null
    try { $have = & node --version } catch { }
    if ($have) { Show-Warn "Node $have can't run HQ's database layer (node:sqlite)." }
    else { Show-Warn 'Node.js is not installed.' }

    if (Get-Command winget -ErrorAction SilentlyContinue) {
        $answer = Read-Host '        Install Node.js 24 LTS with winget now? [Y/n]'
        if ($answer -eq '' -or $answer -match '^[Yy]') {
            winget install OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
            Write-Host ''
            Show-Warn 'Node installed. Close this window, open a NEW terminal, and run setup.ps1 again'
            Show-Muted '(the new PATH only applies to new terminals).'
            exit 0
        }
    }
    Stop-Setup 'Install Node 24 LTS from https://nodejs.org and run setup.ps1 again.'
}

Show-Step 'Choosing a brain'
# Asked up front so the rest can run unattended. Same menu as every other
# installer - it lives in scripts\ai-setup.mjs, not duplicated per platform.
node scripts\ai-setup.mjs ask

Show-Step 'Installing dependencies'
Show-Muted 'A few minutes the first time. None of this is AI.'
npm install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Stop-Setup 'npm install failed - scroll up for the reason.' }

Show-Step 'Setting up your brain'
try { node scripts\ai-setup.mjs apply } catch { Show-Warn "Brain setup skipped - run 'npm run os:setup' any time." }
try { node scripts\ai-deps.mjs ensure | Out-Null } catch { }

Show-Step 'Building and launching HQ'
npm run app
if ($LASTEXITCODE -ne 0) { Stop-Setup "The build failed. Run 'npm run doctor' - it names the cause." }
