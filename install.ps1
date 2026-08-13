# HQ one-line installer - Windows.
#
#   irm https://raw.githubusercontent.com/AnotherHotSpot/Spidey-Tracker-HQ/main/install.ps1 | iex
#
# No Git, no Node. Downloads HQ into %USERPROFILE%\HQ, brings along a private
# copy of Node.js if the machine doesn't have a new-enough one (no admin rights
# needed - it lives inside HQ\.node and touches nothing else), installs
# dependencies, builds, puts an HQ shortcut on the Desktop, and opens HQ. Safe
# to re-run any time: it updates the code in place and never touches your data
# (data\, .env, config\os.toml).
#
# ONE question: full or lite.
#   full  the AI included - installs Ollama and pulls a local model (~5 GB).
#   lite  no AI at all. HQ itself is identical; Spidey, voice and the brain are
#         simply not there. ~5 GB less to download, no Ollama on your machine.
#         Reversible any time with `npm run os:model` inside the HQ folder.
#
# Set $env:HQ_MODE to 'lite' or 'full' beforehand to skip the question
# (unattended installs get 'full' if it is unset and nothing can prompt).
# Override the install location by setting $env:HQ_DIR before running.
$ErrorActionPreference = 'Stop'

$Repo   = 'AnotherHotSpot/Spidey-Tracker-HQ'
$Branch = 'main'
$HQ     = if ($env:HQ_DIR) { $env:HQ_DIR } else { Join-Path $env:USERPROFILE 'HQ' }
$MinMajor = 22
$MinMinor = 5

Write-Host ''
Write-Host '  HQ installer' -ForegroundColor Yellow
Write-Host '  ------------'
Write-Host "  Installing to: $HQ"

# ------------------------------------------------------------------- mode --
# Asked BEFORE anything is downloaded, so choosing lite actually saves the
# download rather than deleting it afterwards.
$Mode = if ($env:HQ_MODE) { $env:HQ_MODE.ToLower() } else { '' }
if ($Mode -ne 'lite' -and $Mode -ne 'full') {
    Write-Host ''
    Write-Host '  Include the AI assistant?' -ForegroundColor Yellow
    Write-Host '    [1] Yes - full install. Spidey, voice and the brain, running on a'
    Write-Host '        free local model. Installs Ollama and pulls ~5 GB. (default)'
    Write-Host '    [2] No - lite install. Everything else in HQ, no AI: calendar,'
    Write-Host '        classes, tasks, budget, habits, resume, internships, the map.'
    Write-Host '        Nothing extra downloaded. You can add the AI later.'
    Write-Host ''
    # Piped from `irm | iex`, so Read-Host may have no console to read from.
    # Anything unreadable or unrecognised means the documented default: full.
    $answer = ''
    try { $answer = Read-Host '  Choice [1/2]' } catch { $answer = '' }
    $Mode = if ($answer -match '^\s*2') { 'lite' } else { 'full' }
}
Write-Host ("  Mode: {0}" -f $(if ($Mode -eq 'lite') { 'lite (no AI)' } else { 'full (with AI)' })) -ForegroundColor Yellow

# ---------------------------------------------------------------- download --
Write-Host '  Downloading HQ...'
$tmp = Join-Path $env:TEMP 'hq-install'
if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
New-Item -ItemType Directory -Force $tmp | Out-Null
$zip = Join-Path $tmp 'hq.zip'
Invoke-WebRequest "https://codeload.github.com/$Repo/zip/refs/heads/$Branch" -OutFile $zip -UseBasicParsing
Expand-Archive $zip -DestinationPath $tmp -Force
$repoName = $Repo.Split('/')[1]
$src = Get-ChildItem $tmp -Directory | Where-Object { $_.Name -like "$repoName-*" } | Select-Object -First 1
if (-not $src) { Write-Host '  Download looks wrong - no repo folder in the zip.' -ForegroundColor Red; exit 1 }
New-Item -ItemType Directory -Force $HQ | Out-Null
Copy-Item -Path (Join-Path $src.FullName '*') -Destination $HQ -Recurse -Force

# -------------------------------------------------------------------- node --
# Use the system Node if it's 22.5+; otherwise fetch a portable Node 24 LTS
# into HQ\.node. Nothing outside the HQ folder is modified.
function Test-NodeOk {
    try {
        $v = (& node --version) 2>$null
        if ($v -match '^v(\d+)\.(\d+)') {
            $maj = [int]$Matches[1]; $min = [int]$Matches[2]
            return ($maj -gt $script:MinMajor -or ($maj -eq $script:MinMajor -and $min -ge $script:MinMinor))
        }
    } catch {}
    return $false
}

$dotNode = Join-Path $HQ '.node'
if (Test-Path (Join-Path $dotNode 'node.exe')) { $env:Path = "$dotNode;$env:Path" }

if (-not (Test-NodeOk)) {
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'win-arm64' } else { 'win-x64' }
    Write-Host "  Node.js 22.5+ not found - fetching a private copy (Node 24 LTS, ~50 MB)..."
    $shas = (Invoke-WebRequest 'https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt' -UseBasicParsing).Content
    if ($shas -match "node-v[\d\.]+-$arch\.zip") {
        $nodeZipName = $Matches[0]
    } else {
        Write-Host "  Could not resolve a Node 24 download for $arch." -ForegroundColor Red
        Write-Host '  Install Node 24 LTS from https://nodejs.org and re-run this installer.'
        exit 1
    }
    $nodeZip = Join-Path $tmp 'node.zip'
    Invoke-WebRequest "https://nodejs.org/dist/latest-v24.x/$nodeZipName" -OutFile $nodeZip -UseBasicParsing
    $nodeTmp = Join-Path $tmp 'node'
    Expand-Archive $nodeZip -DestinationPath $nodeTmp -Force
    $inner = Get-ChildItem $nodeTmp -Directory | Select-Object -First 1
    if (Test-Path $dotNode) { Remove-Item $dotNode -Recurse -Force }
    Move-Item $inner.FullName $dotNode
    $env:Path = "$dotNode;$env:Path"
}
Write-Host "  Node $(& node --version) OK"

# ------------------------------------------------------------ dependencies --
Push-Location $HQ
try {
    Write-Host '  Installing dependencies (first run takes a few minutes)...'
    npm install --no-audit --no-fund --loglevel=error
    if ($LASTEXITCODE -ne 0) { Write-Host '  npm install failed - see output above.' -ForegroundColor Red; exit 1 }

    Write-Host '  Building HQ...'
    npm run build
    if ($LASTEXITCODE -ne 0) { Write-Host '  Build failed - see output above.' -ForegroundColor Red; exit 1 }

    if ($Mode -eq 'lite') {
        # --------------------------------------------------------------- lite --
        # Write [agent] enabled = false, which is HQ's AI master switch: no
        # agent, no voice, no brain, no model ever contacted, and the UI hides
        # the agent surfaces instead of offering things that would refuse.
        # Only ever turns the switch OFF on a config that doesn't have it - an
        # existing config (a re-run over a full install) is left alone.
        Write-Host '  Lite mode: skipping Ollama and the AI packages.'
        node scripts\lite-mode.mjs on
    } else {
        # --------------------------------------------------------- local model --
        # HQ's free, FULLY LOCAL brain: Ollama. This installs it (via winget) if
        # needed, starts the server, and pulls the model sized to this machine's
        # RAM - so the AI agent works out of the box with no account and nothing
        # leaving the machine. Best effort and non-fatal: HQ still opens if this
        # is skipped, and `npm run os:model` re-runs it any time. Prefer Claude,
        # OpenAI, or Gemini? A Claude Code login is picked up automatically;
        # other providers are one edit in config\os.toml (see docs\SETUP.md).
        Write-Host '  Setting up the local AI model (Ollama)...'
        try { node scripts\ollama-setup.mjs } catch { Write-Host "  (Local-model setup skipped: $($_.Exception.Message))" }
        # Re-copying the repo replaced package.json, so a working voice or Claude
        # setup would have been pruned by the npm install above. Put back exactly
        # what this machine is configured for. No-op on a first install.
        try { node scripts\ai-deps.mjs ensure } catch { Write-Host '  (Optional AI packages skipped.)' }
    }

    # ------------------------------------------------------------ shortcut --
    node electron\make-icon.mjs
    powershell -NoProfile -ExecutionPolicy Bypass -File electron\make-shortcut.ps1

    Write-Host ''
    Write-Host '  Installed! Launching HQ - next time, double-click the HQ shortcut' -ForegroundColor Green
    Write-Host '  on your Desktop.'
    if ($Mode -eq 'lite') {
        Write-Host '  Running without the AI. Want it later? Open a terminal in'
        Write-Host "  $HQ and run: npm run os:model"
    } else {
        Write-Host '  The AI agent runs on a free local model; add Claude/OpenAI/Gemini'
        Write-Host '  any time (see docs\SETUP.md).'
    }
    Write-Host '  Set your name and more in Settings.'
    Write-Host ''
    Start-Process wscript.exe -ArgumentList "`"$(Join-Path $HQ 'electron\HQ.vbs')`""
} finally {
    Pop-Location
}
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
