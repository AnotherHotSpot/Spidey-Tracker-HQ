# HQ bootstrap - Windows.
#   powershell -ExecutionPolicy Bypass -File setup.ps1
# Checks Node 22.5+, offers to install it via winget if missing, installs
# dependencies, builds, and opens the app. Safe to re-run any time.
#
# Asks whether to include the AI. Set $env:HQ_MODE to 'lite' or 'full' first to
# skip the question - lite means no Ollama and no model download at all.
$ErrorActionPreference = 'Stop'
$MIN_MAJOR = 22
$MIN_MINOR = 5
$Mode = if ($env:HQ_MODE) { $env:HQ_MODE.ToLower() } else { '' }

function Get-NodeVersion {
    try {
        $v = (& node --version) 2>$null
        if ($v -match '^v(\d+)\.(\d+)') { return @([int]$Matches[1], [int]$Matches[2]) }
    } catch {}
    return $null
}

Write-Host ''
Write-Host '  HQ setup' -ForegroundColor Yellow
Write-Host '  --------'

$node = Get-NodeVersion
$ok = $node -and ($node[0] -gt $MIN_MAJOR -or ($node[0] -eq $MIN_MAJOR -and $node[1] -ge $MIN_MINOR))

if (-not $ok) {
    if ($node) {
        Write-Host "  Found Node v$($node[0]).$($node[1]) - HQ needs $MIN_MAJOR.$MIN_MINOR+ (24 LTS recommended)." -ForegroundColor Red
    } else {
        Write-Host '  Node.js is not installed.' -ForegroundColor Red
    }
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget) {
        $answer = Read-Host '  Install Node.js LTS with winget now? [Y/n]'
        if ($answer -eq '' -or $answer -match '^[Yy]') {
            winget install OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
            Write-Host ''
            Write-Host '  Node installed. Close this window, open a NEW terminal, and run setup.ps1 again' -ForegroundColor Yellow
            Write-Host '  (the new PATH only applies to new terminals).'
            exit 0
        }
    }
    Write-Host '  Install Node.js 24 LTS from https://nodejs.org and run setup.ps1 again.'
    exit 1
}

Write-Host "  Node v$($node[0]).$($node[1]) OK"

if ($Mode -ne 'lite' -and $Mode -ne 'full') {
    $answer = ''
    try { $answer = Read-Host '  Include the AI assistant? Installs Ollama + a local model, ~5 GB. [Y/n]' } catch { $answer = '' }
    $Mode = if ($answer -match '^\s*[Nn]') { 'lite' } else { 'full' }
}

Write-Host '  Installing dependencies (first run takes a few minutes)...'
npm install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Write-Host '  npm install failed - see output above.' -ForegroundColor Red; exit 1 }

if ($Mode -eq 'lite') {
    Write-Host '  Lite mode: no AI. Add it later with "npm run os:model".'
    node scripts\lite-mode.mjs on
} else {
    Write-Host '  Setting up the local AI model (Ollama) - free, fully local...'
    try { node scripts\ollama-setup.mjs } catch { Write-Host '  (Local-model setup skipped; run "npm run os:model" any time.)' }
    try { node scripts\ai-deps.mjs ensure } catch { Write-Host '  (Optional AI packages skipped.)' }
}

Write-Host '  Building and launching HQ...'
npm run app
