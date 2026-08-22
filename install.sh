#!/usr/bin/env bash
# HQ one-line installer — macOS / Linux.
#
#   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/AnotherHotSpot/Spidey-Tracker-HQ/main/install.sh)"
#
# No Git, no Node. Downloads HQ into ~/HQ, brings along a private copy of
# Node.js if the machine's own can't run HQ (no Homebrew, no sudo — it lives
# inside ~/HQ/.node and touches nothing else), installs dependencies, builds,
# creates a double-clickable app (HQ.app in ~/Applications on macOS, a menu
# entry on Linux), and opens HQ. Safe to re-run any time: it updates the code in
# place and never touches your data (data/, .env, config/os.toml).
#
# ONE question, asked early so you can walk away: which brain, if any.
#   none      lite. No AI at all — and nothing extra downloaded.
#   claude    your existing Claude account. One package, no model.
#   ollama    free, fully local. ~5 GB, or nothing if you already have it.
#   endpoint  OpenAI / Gemini / LM Studio / any OpenAI-compatible URL.
# Everything but HQ itself is optional, reversible, and changeable in Settings.
#
# Skip the question with HQ_BRAIN=none|claude|ollama|endpoint|later (HQ_MODE=
# lite|full still works). Override the location with HQ_DIR=/some/path.
#
# Everything this installer creates is listed at the end and removed by
# ./uninstall.sh — nothing else on the machine is touched.
set -euo pipefail

REPO="AnotherHotSpot/Spidey-Tracker-HQ"
BRANCH="main"
HQ_DIR="${HQ_DIR:-$HOME/HQ}"

# ------------------------------------------------------------------- looks --
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  B=$'\033[1m'; D=$'\033[2m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; Z=$'\033[0m'
else
  B=''; D=''; G=''; Y=''; R=''; Z=''
fi
STEP=0
step()  { STEP=$((STEP + 1)); printf '\n  %s[%d/6]%s %s%s%s\n' "$D" "$STEP" "$Z" "$B" "$1" "$Z"; }
info()  { printf '        %s\n' "$1"; }
muted() { printf '        %s%s%s\n' "$D" "$1" "$Z"; }
good()  { printf '        %s%s%s\n' "$G" "$1" "$Z"; }
warn()  { printf '        %s%s%s\n' "$Y" "$1" "$Z"; }
fail()  { printf '\n  %sX  %s%s\n\n' "$R" "$1" "$Z"; exit 1; }

# %-63s pads by BYTES, so keep box contents ASCII — one em dash in here and
# every line below it hangs three columns short.
boxline() { printf '  %s│%s %-63s%s│%s\n' "$D" "$Z" "$1" "$D" "$Z"; }
printf '\n  %s┌────────────────────────────────────────────────────────────────┐%s\n' "$D" "$Z"
boxline "HQ - your classes, calendar, budget and habits in one place"
boxline "Local-first: your data stays in one file on this machine."
printf '  %s└────────────────────────────────────────────────────────────────┘%s\n' "$D" "$Z"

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

# ---------------------------------------------------------------- download --
step "Downloading HQ"
if [ "$SKIP_DOWNLOAD" = "1" ]; then
  info "Using this checkout: $HQ_DIR"
else
  info "Into: $HQ_DIR"
  mkdir -p "$HQ_DIR"
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" \
    | tar -xz --strip-components=1 -C "$HQ_DIR" \
    || fail "Download failed. Check your connection and re-run."
fi

# -------------------------------------------------------------------- node --
step "Checking Node.js"
# ASK THE RUNTIME, DON'T DO VERSION ARITHMETIC. HQ's database layer is Node's
# own built-in SQLite, whose availability moved twice (added flagged in 22.5,
# unflagged in 22.13 / 23.4) and whose feature set varies between builds. A
# version comparison approved Node 23 on a Mac and the install then died mid-
# build with a message about a Next.js page. Running the actual thing HQ needs
# cannot be wrong in that way.
node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  node -e 'const {DatabaseSync} = require("node:sqlite");
           const d = new DatabaseSync(":memory:");
           d.exec("CREATE TABLE t(a)"); d.close();' >/dev/null 2>&1
}

if [ -x "$HQ_DIR/.node/bin/node" ]; then
  export PATH="$HQ_DIR/.node/bin:$PATH"
fi

if node_ok; then
  good "Node $(node --version) can run HQ."
else
  if command -v node >/dev/null 2>&1; then
    warn "Node $(node --version) can't run HQ's database layer."
  else
    info "Node.js isn't installed."
  fi
  os="$(uname -s)"; arch="$(uname -m)"
  case "$os" in
    Darwin) plat="darwin" ;;
    Linux)  plat="linux" ;;
    *) fail "Unsupported OS: $os" ;;
  esac
  case "$arch" in
    arm64|aarch64) narch="arm64" ;;
    x86_64)        narch="x64" ;;
    *) fail "Unsupported CPU: $arch" ;;
  esac
  info "Fetching a private copy of Node 24 LTS (~50 MB, into $HQ_DIR/.node)..."
  muted "Nothing outside that folder is changed, and no sudo is needed."
  tarball="$(curl -fsSL "https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt" \
    | grep -o "node-v[0-9.]*-$plat-$narch\.tar\.gz" | head -1)"
  [ -n "$tarball" ] || fail "Could not resolve a Node 24 download for $plat-$narch.
     Install Node 24 LTS from https://nodejs.org and re-run this installer."
  rm -rf "$HQ_DIR/.node"
  mkdir -p "$HQ_DIR/.node"
  curl -fsSL "https://nodejs.org/dist/latest-v24.x/$tarball" \
    | tar -xz --strip-components=1 -C "$HQ_DIR/.node"
  export PATH="$HQ_DIR/.node/bin:$PATH"
  node_ok || fail "The private Node still can't open a database. Please open an issue."
  good "Node $(node --version) ready (private to HQ)."
fi

cd "$HQ_DIR"

# ------------------------------------------------------------------- brain --
step "Choosing a brain"
# Asked BEFORE the long install so the answer is given while someone is still
# watching, and so a "no AI" answer never downloads an AI. The menu lives in
# Node (scripts/ai-setup.mjs) so every installer on every platform shows the
# same thing.
#
# < /dev/tty because stdin here is the SCRIPT ITSELF under
# `bash -c "$(curl ...)"` — a read from it returns nothing, instantly. When
# there is no terminal at all (CI, provisioning) the script defaults to `later`
# rather than hanging or surprising anyone with a download.
if [ -r /dev/tty ]; then
  node scripts/ai-setup.mjs ask < /dev/tty
else
  node scripts/ai-setup.mjs ask
fi

# ------------------------------------------------------------ dependencies --
step "Installing dependencies"
muted "A few minutes the first time. Nothing here is AI — that comes next."
npm install --no-audit --no-fund --loglevel=error || fail "npm install failed. Scroll up for the reason."

step "Building HQ"
npm run build || fail "The build failed. Run 'npm run doctor' in $HQ_DIR — it names the cause."

step "Setting up your brain"
# Non-fatal on purpose: a failed model pull or a missing key must not undo a
# working HQ. `npm run os:setup` re-runs just this part.
if [ -r /dev/tty ]; then
  node scripts/ai-setup.mjs apply < /dev/tty || warn "Brain setup skipped — run 'npm run os:setup' any time."
else
  node scripts/ai-setup.mjs apply || warn "Brain setup skipped — run 'npm run os:setup' any time."
fi
# Re-copying the repo replaced package.json, so a working voice or Claude setup
# would have been pruned by the npm install above. Put back exactly what this
# machine is configured for. No-op on a first install.
node scripts/ai-deps.mjs ensure >/dev/null 2>&1 || true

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
  LAUNCH_NOTE="Open HQ from ~/Applications (or hit Cmd-Space and type HQ)."
  LAUNCH_PATH="$APP"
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
  LAUNCH_NOTE="Open HQ from your app menu (or run $HQ_DIR/.launcher/hq)."
  LAUNCH_PATH="$desktop_dir/hq.desktop"
fi

# ------------------------------------------------------------------- done --
# The last thing on screen is where everything went. "Where did it install
# stuff, and how do I get rid of it?" should never require reading the source.
printf '\n  %s%s Installed.%s %s\n' "$G" "✓" "$Z" "$LAUNCH_NOTE"
printf '\n  %sEverything HQ put on this machine:%s\n' "$B" "$Z"
printf '    %-22s %s\n' "the app + your data" "$HQ_DIR"
printf '    %-22s %s\n' "the launcher" "$LAUNCH_PATH"
if [ -d "$HOME/.ollama" ]; then
  printf '    %-22s %s\n' "local AI models" "$HOME/.ollama"
fi
printf '\n    %sRemove all of it:%s  cd %s && ./uninstall.sh\n' "$D" "$Z" "$HQ_DIR"
printf '    %sCheck the install:%s npm run doctor    %sChange the AI:%s npm run os:setup\n' "$D" "$Z" "$D" "$Z"
printf '\n  Set your name in Settings. Have fun.\n\n'

if [ "$(uname -s)" = "Darwin" ]; then
  open "$APP"
else
  (nohup "$HQ_DIR/.launcher/hq" >/dev/null 2>&1 &)
fi
