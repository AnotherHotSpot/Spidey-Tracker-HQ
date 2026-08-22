# HQ one-line installer - Windows.
#
#   irm https://raw.githubusercontent.com/AnotherHotSpot/Spidey-Tracker-HQ/main/install.ps1 | iex
#
# No Git, no Node. Downloads HQ into %USERPROFILE%\HQ, brings along a private
# copy of Node.js if the machine's own can't run HQ (no admin rights needed -
# it lives inside HQ\.node and touches nothing else), installs dependencies,
# builds, puts an HQ shortcut on the Desktop, and opens HQ. Safe to re-run any
# time: it updates the code in place and never touches your data (data\, .env,
# config\os.toml).
#
# ONE question, asked early so you can walk away: which brain, if any.
#   none      lite. No AI at all - and nothing extra downloaded.
#   claude    your existing Claude account. One package, no model.
#   ollama    free, fully local. ~5 GB, or nothing if you already have it.
#   endpoint  OpenAI / Gemini / LM Studio / any OpenAI-compatible URL.
#
# Skip the question with $env:HQ_BRAIN = 'none'|'claude'|'ollama'|'endpoint'
# ($env:HQ_MODE = 'lite'|'full' still works). Override the location with
# $env:HQ_DIR. Everything created is listed at the end and removed by
# .\uninstall.ps1 - nothing else on the machine is touched.
#
# KEEP THIS FILE PURE ASCII. PowerShell 5.1 reads a BOM-less .ps1 as ANSI, so a
# single UTF-8 dash inside a string is a parse error and the whole script dies
# before its first line runs.
$ErrorActionPreference = 'Stop'

$Repo   = 'AnotherHotSpot/Spidey-Tracker-HQ'
$Branch = 'main'
$HQ     = if ($env:HQ_DIR) { $env:HQ_DIR } else { Join-Path $env:USERPROFILE 'HQ' }

$script:Step = 0
function Show-Step($text) {
    $script:Step++
    Write-Host ''
    Write-Host ("  [{0}/6] " -f $script:Step) -NoNewline -ForegroundColor DarkGray
    Write-Host $text -ForegroundColor White
}
function Show-Info($text)  { Write-Host "        $text" }
function Show-Muted($text) { Write-Host "        $text" -ForegroundColor DarkGray }
function Show-Good($text)  { Write-Host "        $text" -ForegroundColor Green }
function Show-Warn($text)  { Write-Host "        $text" -ForegroundColor Yellow }
function Stop-Install($text) {
    Write-Host ''
    Write-Host "  X  $text" -ForegroundColor Red
    Write-Host ''
    exit 1
}

Write-Host ''
Write-Host '  +----------------------------------------------------------------+' -ForegroundColor DarkGray
Write-Host '  | HQ - your classes, calendar, budget and habits in one place     |'
Write-Host '  | Local-first: your data stays in one file on this machine.       |'
Write-Host '  +----------------------------------------------------------------+' -ForegroundColor DarkGray

# ---------------------------------------------------------------- download --
Show-Step 'Downloading HQ'
Show-Info "Into: $HQ"
$tmp = Join-Path $env:TEMP 'hq-install'
if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
New-Item -ItemType Directory -Force $tmp | Out-Null
$zip = Join-Path $tmp 'hq.zip'
Invoke-WebRequest "https://codeload.github.com/$Repo/zip/refs/heads/$Branch" -OutFile $zip -UseBasicParsing
Expand-Archive $zip -DestinationPath $tmp -Force
$repoName = $Repo.Split('/')[1]
$src = Get-ChildItem $tmp -Directory | Where-Object { $_.Name -like "$repoName-*" } | Select-Object -First 1
if (-not $src) { Stop-Install 'Download looks wrong - no repo folder in the zip.' }
New-Item -ItemType Directory -Force $HQ | Out-Null
Copy-Item -Path (Join-Path $src.FullName '*') -Destination $HQ -Recurse -Force

# -------------------------------------------------------------------- node --
Show-Step 'Checking Node.js'
# ASK THE RUNTIME, DON'T DO VERSION ARITHMETIC. HQ's database layer is Node's
# own built-in SQLite, whose availability moved twice (added flagged in 22.5,
# unflagged in 22.13 / 23.4) and whose feature set varies between builds. A
# version comparison approved Node 23 on a Mac and the install then died mid-
# build with a message about a Next.js page. Running the actual thing HQ needs
# cannot be wrong in that way.
#
# The probe catches inside JS and prints a word, so node always exits 0 and
# nothing lands on stderr (in PowerShell 5.1 a native command's stderr is an
# error record, which would derail $ErrorActionPreference = 'Stop').
function Test-NodeOk {
    try {
        $probe = & node -e "try { const {DatabaseSync} = require('node:sqlite'); const d = new DatabaseSync(':memory:'); d.exec('CREATE TABLE t(a)'); d.close(); console.log('ok'); } catch (e) { console.log('no'); }"
        return ($probe -join '') -match 'ok'
    } catch { return $false }
}

$dotNode = Join-Path $HQ '.node'
if (Test-Path (Join-Path $dotNode 'node.exe')) { $env:Path = "$dotNode;$env:Path" }

if (Test-NodeOk) {
    Show-Good "Node $(& node --version) can run HQ."
} else {
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'win-arm64' } else { 'win-x64' }
    Show-Warn "This machine's Node can't run HQ's database layer."
    Show-Info 'Fetching a private copy of Node 24 LTS (~50 MB, into HQ\.node)...'
    Show-Muted 'Nothing outside that folder is changed, and no admin rights are needed.'
    $shas = (Invoke-WebRequest 'https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt' -UseBasicParsing).Content
    if ($shas -match "node-v[\d\.]+-$arch\.zip") {
        $nodeZipName = $Matches[0]
    } else {
        Stop-Install "Could not resolve a Node 24 download for $arch. Install Node 24 LTS from https://nodejs.org and re-run."
    }
    $nodeZip = Join-Path $tmp 'node.zip'
    Invoke-WebRequest "https://nodejs.org/dist/latest-v24.x/$nodeZipName" -OutFile $nodeZip -UseBasicParsing
    $nodeTmp = Join-Path $tmp 'node'
    Expand-Archive $nodeZip -DestinationPath $nodeTmp -Force
    $inner = Get-ChildItem $nodeTmp -Directory | Select-Object -First 1
    if (Test-Path $dotNode) { Remove-Item $dotNode -Recurse -Force }
    Move-Item $inner.FullName $dotNode
    $env:Path = "$dotNode;$env:Path"
    if (-not (Test-NodeOk)) { Stop-Install "The private Node still can't open a database. Please open an issue." }
    Show-Good "Node $(& node --version) ready (private to HQ)."
}

Push-Location $HQ
try {
    # ---------------------------------------------------------------- brain --
    Show-Step 'Choosing a brain'
    # Asked BEFORE the long install so the answer is given while someone is
    # still watching, and so a "no AI" answer never downloads an AI. The menu
    # lives in Node so every installer on every platform shows the same thing.
    node scripts\ai-setup.mjs ask

    # --------------------------------------------------------- dependencies --
    Show-Step 'Installing dependencies'
    Show-Muted 'A few minutes the first time. Nothing here is AI - that comes next.'
    npm install --no-audit --no-fund --loglevel=error
    if ($LASTEXITCODE -ne 0) { Stop-Install 'npm install failed - scroll up for the reason.' }

    Show-Step 'Building HQ'
    npm run build
    if ($LASTEXITCODE -ne 0) { Stop-Install "The build failed. Run 'npm run doctor' in $HQ - it names the cause." }

    Show-Step 'Setting up your brain'
    # Non-fatal on purpose: a failed model pull or a missing key must not undo
    # a working HQ. `npm run os:setup` re-runs just this part.
    try { node scripts\ai-setup.mjs apply } catch { Show-Warn "Brain setup skipped - run 'npm run os:setup' any time." }
    # Re-copying the repo replaced package.json, so a working voice or Claude
    # setup would have been pruned by the npm install above. Put back exactly
    # what this machine is configured for. No-op on a first install.
    try { node scripts\ai-deps.mjs ensure | Out-Null } catch { }

    # ------------------------------------------------------------ shortcut --
    node electron\make-icon.mjs
    powershell -NoProfile -ExecutionPolicy Bypass -File electron\make-shortcut.ps1

    # ---------------------------------------------------------------- done --
    # The last thing on screen is where everything went. "Where did it install
    # stuff, and how do I get rid of it?" should never require reading source.
    Write-Host ''
    Write-Host '  Installed. ' -NoNewline -ForegroundColor Green
    Write-Host 'Double-click the HQ shortcut on your Desktop next time.'
    Write-Host ''
    Write-Host '  Everything HQ put on this machine:' -ForegroundColor White
    Write-Host ("    {0,-22} {1}" -f 'the app + your data', $HQ)
    Write-Host ("    {0,-22} {1}" -f 'the shortcut', (Join-Path ([Environment]::GetFolderPath('Desktop')) 'HQ.lnk'))
    $ollamaDir = Join-Path $env:USERPROFILE '.ollama'
    if (Test-Path $ollamaDir) { Write-Host ("    {0,-22} {1}" -f 'local AI models', $ollamaDir) }
    Write-Host ''
    Write-Host "    Remove all of it:  cd $HQ; .\uninstall.ps1" -ForegroundColor DarkGray
    Write-Host '    Check the install: npm run doctor     Change the AI: npm run os:setup' -ForegroundColor DarkGray
    Write-Host ''
    Write-Host '  Set your name in Settings. Have fun.'
    Write-Host ''
    Start-Process wscript.exe -ArgumentList "`"$(Join-Path $HQ 'electron\HQ.vbs')`""
} finally {
    Pop-Location
}
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
