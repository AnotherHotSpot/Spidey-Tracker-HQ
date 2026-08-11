#!/usr/bin/env bash
# HQ bootstrap — macOS / Linux.
#   ./setup.sh
# Checks Node 22.5+, offers to install it (brew / nvm hint) if missing,
# installs dependencies, builds, and opens the app. Safe to re-run any time.
set -euo pipefail
MIN_MAJOR=22
MIN_MINOR=5

echo ""
echo "  HQ setup"
echo "  --------"

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  local v major minor
  v="$(node --version)"           # vX.Y.Z
  major="${v#v}"; major="${major%%.*}"
  minor="${v#v*.}"; minor="${minor%%.*}"
  [ "$major" -gt "$MIN_MAJOR" ] || { [ "$major" -eq "$MIN_MAJOR" ] && [ "$minor" -ge "$MIN_MINOR" ]; }
}

if ! node_ok; then
  if command -v node >/dev/null 2>&1; then
    echo "  Found Node $(node --version) — HQ needs ${MIN_MAJOR}.${MIN_MINOR}+ (24 LTS recommended)."
  else
    echo "  Node.js is not installed."
  fi
  if command -v brew >/dev/null 2>&1; then
    read -r -p "  Install Node.js with Homebrew now? [Y/n] " answer
    if [ -z "$answer" ] || [[ "$answer" =~ ^[Yy] ]]; then
      brew install node
    else
      echo "  Install Node.js 24 LTS from https://nodejs.org and re-run ./setup.sh."
      exit 1
    fi
  else
    echo "  Install Node.js 24 LTS from https://nodejs.org (or via nvm: 'nvm install 24')"
    echo "  and re-run ./setup.sh."
    exit 1
  fi
fi

echo "  Node $(node --version) OK"
echo "  Installing dependencies (first run takes a few minutes)..."
npm install --no-audit --no-fund

echo "  Setting up the local AI model (Ollama) — free, fully local..."
node scripts/ollama-setup.mjs || echo "  (Local-model setup skipped; run 'npm run os:model' any time.)"

echo "  Building and launching HQ..."
npm run app
