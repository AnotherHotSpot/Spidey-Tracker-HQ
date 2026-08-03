#!/usr/bin/env bash
# HQ one-line installer — macOS / Linux.
#
#   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/AnotherHotSpot/Agentic-OSHQ/main/install.sh)"
#
# No Git, no Node, no questions. Downloads HQ into ~/HQ, brings along a
# private copy of Node.js if the machine doesn't have a new-enough one
# (no Homebrew, no sudo — it lives inside ~/HQ/.node and touches nothing
# else), installs dependencies, builds, creates a double-clickable app
# (HQ.app in ~/Applications on macOS, a menu entry on Linux), and opens HQ.
# Safe to re-run any time: it updates the code in place and never touches
# your data (data/, .env).
#
# Override the install location with:  HQ_DIR=/some/path bash install.sh
set -euo pipefail

REPO="AnotherHotSpot/Agentic-OSHQ"
BRANCH="main"
HQ_DIR="${HQ_DIR:-$HOME/HQ}"
MIN_MAJOR=22
MIN_MINOR=5

echo ""
echo "  HQ installer"
echo "  ------------"

# If this script is being run from inside a git clone (./install.sh) rather
# than piped from curl, install THAT checkout in place — no re-download.
SKIP_DOWNLOAD=0
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [ -f "$script_dir/package.json" ] && grep -q '"name": "hq"' "$script_dir/package.json"; then
    HQ_DIR="$script_dir"
    SKIP_DOWNLOAD=1
  fi
fi
echo "  Installing to: $HQ_DIR"

# ---------------------------------------------------------------- download --
if [ "$SKIP_DOWNLOAD" = "1" ]; then
  echo "  Using this checkout (skipping download)."
else
  echo "  Downloading HQ..."
  mkdir -p "$HQ_DIR"
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" \
    | tar -xz --strip-components=1 -C "$HQ_DIR"
fi

# -------------------------------------------------------------------- node --
# Use the system Node if it's 22.5+; otherwise fetch a portable Node 24 LTS
# into $HQ_DIR/.node. Nothing outside $HQ_DIR is modified.
node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  local v major minor
  v="$(node --version)"           # vX.Y.Z
  major="${v#v}"; major="${major%%.*}"
  minor="${v#v*.}"; minor="${minor%%.*}"
  [ "$major" -gt "$MIN_MAJOR" ] || { [ "$major" -eq "$MIN_MAJOR" ] && [ "$minor" -ge "$MIN_MINOR" ]; }
}

if [ -x "$HQ_DIR/.node/bin/node" ]; then
  export PATH="$HQ_DIR/.node/bin:$PATH"
fi

if ! node_ok; then
  os="$(uname -s)"; arch="$(uname -m)"
  case "$os" in
    Darwin) plat="darwin" ;;
    Linux)  plat="linux" ;;
    *) echo "  Unsupported OS: $os"; exit 1 ;;
  esac
  case "$arch" in
    arm64|aarch64) narch="arm64" ;;
    x86_64)        narch="x64" ;;
    *) echo "  Unsupported CPU: $arch"; exit 1 ;;
  esac
  echo "  Node.js 22.5+ not found — fetching a private copy (Node 24 LTS, ~50 MB)..."
  tarball="$(curl -fsSL "https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt" \
    | grep -o "node-v[0-9.]*-$plat-$narch\.tar\.gz" | head -1)"
  if [ -z "$tarball" ]; then
    echo "  Could not resolve a Node 24 download for $plat-$narch."
    echo "  Install Node 24 LTS from https://nodejs.org and re-run this installer."
    exit 1
  fi
  rm -rf "$HQ_DIR/.node"
  mkdir -p "$HQ_DIR/.node"
  curl -fsSL "https://nodejs.org/dist/latest-v24.x/$tarball" \
    | tar -xz --strip-components=1 -C "$HQ_DIR/.node"
  export PATH="$HQ_DIR/.node/bin:$PATH"
fi
echo "  Node $(node --version) OK"

# ------------------------------------------------------------ dependencies --
cd "$HQ_DIR"
echo "  Installing dependencies (first run takes a few minutes)..."
npm install --no-audit --no-fund --loglevel=error

echo "  Building HQ..."
npm run build

# ------------------------------------------------------------- local model --
# If this machine has no Claude Code login, Jarvis will run on a local Ollama
# model (free, offline). Best effort: install Ollama where we cleanly can and
# pre-download the default model on machines with the memory for it. Every
# failure here is non-fatal — the in-app setup wizard covers the same ground.
if [ ! -f "$HOME/.claude/.credentials.json" ]; then
  (
    set +e
    if ! command -v ollama >/dev/null 2>&1; then
      if [ "$(uname -s)" = "Darwin" ]; then
        if command -v brew >/dev/null 2>&1; then
          echo "  No Claude login found — installing Ollama (free local brain for Jarvis)..."
          brew install --quiet ollama && brew services start ollama >/dev/null 2>&1
        else
          echo "  Tip: install Ollama from https://ollama.com and Jarvis runs free + fully local."
        fi
      else
        echo "  No Claude login found — installing Ollama (free local brain for Jarvis)..."
        curl -fsSL https://ollama.com/install.sh | sh
      fi
    fi
    if command -v ollama >/dev/null 2>&1; then
      ollama list >/dev/null 2>&1 || { (nohup ollama serve >/dev/null 2>&1 &) ; sleep 3; }
      if [ "$(uname -s)" = "Darwin" ]; then
        mem_gb=$(( $(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1073741824 ))
      else
        mem_gb=$(( $(awk '/MemTotal/ {print $2}' /proc/meminfo 2>/dev/null || echo 0) / 1048576 ))
      fi
      if [ "$mem_gb" -ge 12 ]; then
        if ! ollama list 2>/dev/null | grep -q '^granite4.1:8b'; then
          echo "  Downloading Jarvis's local model (granite4.1:8b, ~5 GB) in the background..."
          (nohup ollama pull granite4.1:8b >/dev/null 2>&1 &)
        fi
      else
        echo "  Under 12 GB RAM — the setup wizard will fetch a smaller local model instead."
      fi
    fi
  ) || true
fi

# ---------------------------------------------------------------- launcher --
# A tiny wrapper script both launchers share. GUI-launched apps get a minimal
# PATH, so it re-adds the portable Node and the usual Homebrew/system spots.
mkdir -p "$HQ_DIR/.launcher"
cat > "$HQ_DIR/.launcher/hq" <<LAUNCH
#!/bin/bash
HQ_DIR="$HQ_DIR"
export PATH="\$HQ_DIR/.node/bin:/opt/homebrew/bin:/usr/local/bin:\$PATH"
cd "\$HQ_DIR" || exit 1
exec npm run app:dev
LAUNCH
chmod +x "$HQ_DIR/.launcher/hq"

if [ "$(uname -s)" = "Darwin" ]; then
  APP="$HOME/Applications/HQ.app"
  mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
  cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>HQ</string>
  <key>CFBundleDisplayName</key><string>HQ</string>
  <key>CFBundleIdentifier</key><string>local.hq.app</string>
  <key>CFBundleVersion</key><string>1.0</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>HQ</string>
  <key>CFBundleIconFile</key><string>HQ</string>
</dict></plist>
PLIST
  cp "$HQ_DIR/.launcher/hq" "$APP/Contents/MacOS/HQ"
  chmod +x "$APP/Contents/MacOS/HQ"
  # Best-effort icon: render icon.png, convert to .icns with the built-in tools.
  if command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
    (
      set +e
      node electron/make-icon.mjs >/dev/null 2>&1
      iconset="$HQ_DIR/.launcher/HQ.iconset"
      rm -rf "$iconset"; mkdir -p "$iconset"
      for s in 16 32 64 128 256; do
        sips -z $s $s "$HQ_DIR/electron/icon.png" --out "$iconset/icon_${s}x${s}.png" >/dev/null 2>&1
      done
      iconutil -c icns "$iconset" -o "$APP/Contents/Resources/HQ.icns" >/dev/null 2>&1
      rm -rf "$iconset"
    ) || true
  fi
  echo ""
  echo "  Installed! Launching HQ — next time, open HQ from ~/Applications"
  echo "  (or hit Cmd-Space and type HQ)."
  open "$APP"
else
  # Linux: a menu entry (best-effort; launch with ~/HQ/.launcher/hq otherwise).
  desktop_dir="$HOME/.local/share/applications"
  mkdir -p "$desktop_dir"
  node electron/make-icon.mjs >/dev/null 2>&1 || true
  cat > "$desktop_dir/hq.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=HQ
Comment=HQ - Life Manager
Exec=$HQ_DIR/.launcher/hq
Icon=$HQ_DIR/electron/icon.png
Terminal=false
Categories=Office;
DESKTOP
  echo ""
  echo "  Installed! Launching HQ — next time, open HQ from your app menu"
  echo "  (or run $HQ_DIR/.launcher/hq)."
  (nohup "$HQ_DIR/.launcher/hq" >/dev/null 2>&1 &)
fi

echo "  First launch shows the setup wizard — everything is skippable."
echo ""
