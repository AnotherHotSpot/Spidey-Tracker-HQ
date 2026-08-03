# HQ one-line installer — Windows.
#
#   irm https://raw.githubusercontent.com/AnotherHotSpot/Agentic-OSHQ/main/install.ps1 | iex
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

$Repo   = 'AnotherHotSpot/Agentic-OSHQ'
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
    # If this machine has no Claude Code login, Jarvis will run on a local
    # Ollama model (free, offline). Best effort; the setup wizard is the backstop.
    $claudeCreds = Join-Path $env:USERPROFILE '.claude\.credentials.json'
    if (-not (Test-Path $claudeCreds)) {
        try {
            $cmd = Get-Command ollama -ErrorAction SilentlyContinue
            $ollamaExe = if ($cmd) { $cmd.Source } else { Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe' }
            if (-not (Test-Path $ollamaExe)) {
                $winget = Get-Command winget -ErrorAction SilentlyContinue
                if ($winget) {
                    Write-Host '  No Claude login found - installing Ollama (free local brain for Jarvis)...'
                    winget install -e --id Ollama.Ollama --silent --accept-package-agreements --accept-source-agreements
                } else {
                    Write-Host '  Tip: install Ollama from https://ollama.com and Jarvis runs free + fully local.'
                }
            }
            if (Test-Path $ollamaExe) {
                $memGB = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
                if ($memGB -ge 12) {
                    $tags = (& $ollamaExe list) 2>$null
                    if (-not ($tags | Select-String '^granite4\.1:8b')) {
                        try { Start-Process $ollamaExe -ArgumentList 'serve' -WindowStyle Hidden -ErrorAction Stop; Start-Sleep 3 } catch {}
                        Write-Host '  Downloading Jarvis local model (granite4.1:8b, ~5 GB) in the background...'
                        Start-Process $ollamaExe -ArgumentList 'pull','granite4.1:8b' -WindowStyle Hidden
                    }
                } else {
                    Write-Host '  Under 12 GB RAM - the setup wizard will fetch a smaller local model instead.'
                }
            }
        } catch { Write-Host "  (Ollama setup skipped: $($_.Exception.Message))" }
    }

    # ------------------------------------------------------------ shortcut --
    node electron\make-icon.mjs
    powershell -NoProfile -ExecutionPolicy Bypass -File electron\make-shortcut.ps1

    Write-Host ''
    Write-Host '  Installed! Launching HQ - next time, double-click the HQ shortcut' -ForegroundColor Green
    Write-Host '  on your Desktop.'
    Write-Host '  First launch shows the setup wizard - everything is skippable.'
    Write-Host ''
    Start-Process wscript.exe -ArgumentList "`"$(Join-Path $HQ 'electron\HQ.vbs')`""
} finally {
    Pop-Location
}
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
