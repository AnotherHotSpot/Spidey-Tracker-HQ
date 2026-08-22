# HQ uninstaller - Windows.
#
#   cd $env:USERPROFILE\HQ ; .\uninstall.ps1
#
# Shows everything HQ put on this machine, with sizes, and removes only what
# you pick. Nothing is deleted without you seeing the exact list first and
# typing the confirmation.
#
#   -DryRun   list what WOULD be removed and stop
#
# Ollama is treated as somebody else's software, because it might be: it is a
# general-purpose tool other apps use too, so it is always a separate question
# and never part of "remove HQ".
#
# KEEP THIS FILE PURE ASCII - see the note at the top of install.ps1.
param([switch]$DryRun)
$ErrorActionPreference = 'Stop'

$HQ = Split-Path -Parent $MyInvocation.MyCommand.Path

# Refuse to run anywhere that isn't an HQ install. Recursive deletion of a
# mystery directory is exactly the accident this check exists to prevent.
$manifest = Join-Path $HQ 'package.json'
if (-not (Test-Path $manifest) -or -not ((Get-Content $manifest -Raw) -match '"name":\s*"hq"')) {
    Write-Host "  This doesn't look like an HQ folder: $HQ" -ForegroundColor Red
    exit 1
}

function Get-Size($path) {
    if (-not (Test-Path $path)) { return $null }
    if (Test-Path $path -PathType Leaf) { return (Get-Item $path).Length }
    $m = Get-ChildItem $path -Recurse -File -Force -ErrorAction SilentlyContinue |
         Measure-Object -Property Length -Sum
    return [long]$m.Sum
}
function Format-Size($bytes) {
    if ($null -eq $bytes) { return '-' }
    if ($bytes -ge 1GB) { return ('{0:N1} GB' -f ($bytes / 1GB)) }
    if ($bytes -ge 1MB) { return ('{0:N0} MB' -f ($bytes / 1MB)) }
    return ('{0:N0} KB' -f ($bytes / 1KB))
}
function Show-Row($label, $path) {
    if (-not (Test-Path $path)) { return }
    Write-Host ("    {0,-24} {1,-9} " -f $label, (Format-Size (Get-Size $path))) -NoNewline
    Write-Host $path -ForegroundColor DarkGray
}

$desktopLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'HQ.lnk'
$ollamaDir  = Join-Path $env:USERPROFILE '.ollama'
$dataDir    = Join-Path $HQ 'data'

Write-Host ''
Write-Host '  HQ - what is on this machine'
Write-Host '  ----------------------------' -ForegroundColor DarkGray
Write-Host ''
Write-Host '  Measuring...' -ForegroundColor DarkGray
Show-Row 'HQ itself (code)'  $HQ
Show-Row '  your data'       $dataDir
Show-Row '  dependencies'    (Join-Path $HQ 'node_modules')
Show-Row '  build output'    (Join-Path $HQ '.next')
Show-Row '  private Node.js' (Join-Path $HQ '.node')
Show-Row '  voice models'    (Join-Path $HQ 'data\os\models')
Show-Row 'shortcut'          $desktopLnk
Show-Row 'Ollama models'     $ollamaDir
Write-Host ''
Write-Host '  That is the whole list. HQ writes nothing anywhere else - no system' -ForegroundColor DarkGray
Write-Host '  files, no registry keys, no startup entries, no services.' -ForegroundColor DarkGray
Write-Host ''

if ($DryRun) {
    Write-Host '  -DryRun: nothing removed.' -ForegroundColor DarkGray
    Write-Host ''
    exit 0
}

Write-Host '  What would you like to remove?'
Write-Host '    [1] Just the big rebuildable parts  - node_modules, build output,'
Write-Host '        private Node. Keeps HQ and your data. Re-run setup.ps1 to restore.' -ForegroundColor DarkGray
Write-Host '    [2] All of HQ, but keep my data     - copies data\ next to the folder'
Write-Host '        first, then removes everything else.' -ForegroundColor DarkGray
Write-Host '    [3] All of HQ and my data           - permanent.'
Write-Host '    [Enter] Cancel'
Write-Host ''
$choice = Read-Host '  Choice [1/2/3]'

$targets = @()
$keepDataTo = $null
switch ($choice.Trim()) {
    '1' { $targets = @((Join-Path $HQ 'node_modules'), (Join-Path $HQ '.next'), (Join-Path $HQ '.node')) }
    '2' {
        $keepDataTo = Join-Path (Split-Path -Parent $HQ) ('HQ-data-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
        $targets = @($HQ, $desktopLnk)
    }
    '3' { $targets = @($HQ, $desktopLnk) }
    default {
        Write-Host ''
        Write-Host '  Cancelled - nothing removed.'
        Write-Host ''
        exit 0
    }
}

# Show the literal paths, then require the word. A y/n on a destructive action
# is too easy to hit by reflex.
Write-Host ''
Write-Host '  These will be permanently deleted:' -ForegroundColor Yellow
foreach ($t in $targets) { if (Test-Path $t) { Write-Host "    $t" } }
if ($keepDataTo) { Write-Host "  Your data will be copied to: $keepDataTo" -ForegroundColor Green }
Write-Host ''
$confirm = Read-Host '  Type remove to confirm'
if ($confirm.Trim() -ne 'remove') {
    Write-Host ''
    Write-Host '  Cancelled - nothing removed.'
    Write-Host ''
    exit 0
}

if ($keepDataTo -and (Test-Path $dataDir)) {
    Copy-Item $dataDir $keepDataTo -Recurse -Force
    Write-Host ''
    Write-Host "  Data copied to $keepDataTo" -ForegroundColor Green
}

# Removing the folder this script is running from: step outside it first, or
# Windows refuses to delete the current directory.
Set-Location (Split-Path -Parent $HQ)
foreach ($t in $targets) {
    if (-not (Test-Path $t)) { continue }
    Remove-Item $t -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path $t) { Write-Host "  could not remove  $t (is HQ still running?)" -ForegroundColor Yellow }
    else { Write-Host "  removed  $t" }
}

Write-Host ''
if (Test-Path $ollamaDir) {
    # Separate question, separate confirmation: other software uses Ollama, and
    # the models are the largest thing on this list by far.
    Write-Host ("  Ollama is still installed ({0} of models in {1})." -f (Format-Size (Get-Size $ollamaDir)), $ollamaDir)
    Write-Host '  Other apps may use it. To remove it yourself:' -ForegroundColor DarkGray
    Write-Host "    Remove-Item '$ollamaDir' -Recurse -Force" -ForegroundColor DarkGray
    Write-Host '    winget uninstall Ollama.Ollama' -ForegroundColor DarkGray
    Write-Host ''
}
Write-Host '  Done.' -ForegroundColor Green
Write-Host ''
