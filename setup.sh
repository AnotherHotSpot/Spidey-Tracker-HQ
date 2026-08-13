#!/usr/bin/env bash
# HQ bootstrap — macOS / Linux.
#   ./setup.sh              ask whether to include the AI
#   HQ_MODE=lite ./setup.sh no AI: no Ollama, no model download
#   HQ_MODE=full ./setup.sh the AI included, no question asked
# Checks Node 22.5+, offers to install it (brew / nvm hint) if missing,
# installs dependencies, builds, and opens the app. Safe to re-run any time.
set -euo pipefail
MIN_MAJOR=22
MIN_MINOR=5
HQ_MODE="${HQ_MODE:-}"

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

# Run from a real terminal here (not piped from curl like install.sh), so a
# plain `read` works. Default stays full when there is nothing to prompt on.
if [ "$HQ_MODE" != "lite" ] && [ "$HQ_MODE" != "full" ]; then
  if [ -t 0 ]; then
    read -r -p "  Include the AI assistant? Installs Ollama + a local model, ~5 GB. [Y/n] " answer
    case "$answer" in [Nn]*) HQ_MODE="lite" ;; *) HQ_MODE="full" ;; esac
  else
    HQ_MODE="full"
  fi
fi

echo "  Installing dependencies (first run takes a few minutes)..."
npm install --no-audit --no-fund

if [ "$HQ_MODE" = "lite" ]; then
  echo "  Lite mode: no AI. Add it later with 'npm run os:model'."
  node scripts/lite-mode.mjs on
else
  echo "  Setting up the local AI model (Ollama) — free, fully local..."
  node scripts/ollama-setup.mjs || echo "  (Local-model setup skipped; run 'npm run os:model' any time.)"
  node scripts/ai-deps.mjs ensure || echo "  (Optional AI packages skipped.)"
fi

echo "  Building and launching HQ..."
npm run app
