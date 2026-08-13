# Creates a "HQ" shortcut on the Desktop that boots the app with one click
# (via the hidden VBS launcher) and uses the ember icon.
#
# Points at the Electron shell (electron\HQ.vbs) by default. Pass -WebView for a
# shortcut to the lightweight WebView2 shell (shell\HQ.vbs -> shell\webview.mjs).
param([switch]$WebView)
$ErrorActionPreference = 'Stop'

$scriptDir = $PSScriptRoot                       # ...\hq\electron
$root      = Split-Path -Parent $scriptDir       # ...\hq
$vbs       = if ($WebView) { Join-Path $root 'shell\HQ.vbs' } else { Join-Path $scriptDir 'HQ.vbs' }
$icon      = Join-Path $scriptDir 'icon.ico'
$desktop   = [Environment]::GetFolderPath('Desktop')
$lnkPath   = Join-Path $desktop 'HQ.lnk'

$ws = New-Object -ComObject WScript.Shell
$lnk = $ws.CreateShortcut($lnkPath)
$lnk.TargetPath       = 'wscript.exe'
$lnk.Arguments        = '"' + $vbs + '"'
$lnk.WorkingDirectory = $root
$lnk.Description       = 'HQ - Life Manager'
if (Test-Path $icon) { $lnk.IconLocation = $icon }
$lnk.Save()

Write-Host "Created shortcut: $lnkPath"
