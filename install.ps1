# HQ one-line installer — Windows.
#
#   irm https://raw.githubusercontent.com/AnotherHotSpot/Spidey-Tracker-HQ/main/install.ps1 | iex
#
# No Git, no Node, no questions. Downloads HQ into %USERPROFILE%\HQ, brings
# along a private copy of Node.js if the machine doesn't have a new-enough one
# (no admin rights needed — it lives inside HQ\.node and touches nothing else),
# installs dependencies, builds, puts an HQ shortcut on the Desktop, and opens
# HQ. Safe to re-run any time: it updates the code in place and never touches
# your data (data\, .env).
#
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

    # --------------------------------------------------------- local model --
    # HQ ships with a FREE, FULLY LOCAL brain: Ollama. This installs it (via
    # winget) if needed, starts the server, and pulls the model sized to this
    # machine's RAM - so the AI agent works out of the box with no account and
    # nothing leaving the machine. Best effort and non-fatal: HQ still opens if
    # this is skipped, and `npm run os:model` re-runs it any time. Prefer Claude,
    # OpenAI, or Gemini? A Claude Code login is picked up automatically; other
    # providers are one edit in config\os.toml (see docs\SETUP.md).
    Write-Host '  Setting up the local AI model (Ollama)...'
    try { node scripts\ollama-setup.mjs } catch { Write-Host "  (Local-model setup skipped: $($_.Exception.Message))" }

    # ------------------------------------------------------------ shortcut --
    node electron\make-icon.mjs
    powershell -NoProfile -ExecutionPolicy Bypass -File electron\make-shortcut.ps1

    Write-Host ''
    Write-Host '  Installed! Launching HQ - next time, double-click the HQ shortcut' -ForegroundColor Green
    Write-Host '  on your Desktop.'
    Write-Host '  The AI agent runs on a free local model; add Claude/OpenAI/Gemini'
    Write-Host '  any time (see docs\SETUP.md). Set your name and more in Settings.'
    Write-Host ''
    Start-Process wscript.exe -ArgumentList "`"$(Join-Path $HQ 'electron\HQ.vbs')`""
} finally {
    Pop-Location
}
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
