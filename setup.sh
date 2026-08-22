#!/usr/bin/env bash
# HQ bootstrap — macOS / Linux, run from inside a clone.
#
#   ./setup.sh                 ask which brain (if any) to use
#   HQ_BRAIN=none ./setup.sh   no AI: nothing extra downloaded
#   HQ_BRAIN=claude ./setup.sh your Claude account (one package, no model)
#   HQ_BRAIN=ollama ./setup.sh the free local model (~5 GB, or 0 if installed)
#
# Checks that this machine's Node can actually run HQ, installs dependencies,
# builds, sets up the brain you picked, and opens the app. Safe to re-run.
#
# For a machine with no Node at all, use install.sh instead — it brings its own.
set -euo pipefail

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  B=$'\033[1m'; D=$'\033[2m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; Z=$'\033[0m'
else
  B=''; D=''; G=''; Y=''; R=''; Z=''
fi
STEP=0
step()  { STEP=$((STEP + 1)); printf '\n  %s[%d/5]%s %s%s%s\n' "$D" "$STEP" "$Z" "$B" "$1" "$Z"; }
info()  { printf '        %s\n' "$1"; }
muted() { printf '        %s%s%s\n' "$D" "$1" "$Z"; }
good()  { printf '        %s%s%s\n' "$G" "$1" "$Z"; }
warn()  { printf '        %s%s%s\n' "$Y" "$1" "$Z"; }
fail()  { printf '\n  %sX  %s%s\n\n' "$R" "$1" "$Z"; exit 1; }

printf '\n  %sHQ setup%s\n  %s--------%s\n' "$B" "$Z" "$D" "$Z"

step "Checking Node.js"
# What HQ needs is not a version number but a working node:sqlite — see the
# long note in install.sh. Node 24 LTS is the recommendation; 22.16+ also works.
node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  node -e 'const {DatabaseSync} = require("node:sqlite");
           const d = new DatabaseSync(":memory:");
           d.exec("CREATE TABLE t(a)"); d.close();' >/dev/null 2>&1
}

if node_ok; then
  good "Node $(node --version) can run HQ."
else
  if command -v node >/dev/null 2>&1; then
    warn "Node $(node --version) can't run HQ's database layer (node:sqlite)."
  else
    warn "Node.js is not installed."
  fi
  if command -v brew >/dev/null 2>&1; then
    read -r -p "        Install Node.js 24 with Homebrew now? [Y/n] " answer
    if [ -z "$answer" ] || [[ "$answer" =~ ^[Yy] ]]; then
      brew install node@24 || brew install node
      node_ok || fail "Node still can't run HQ. Install Node 24 LTS from https://nodejs.org."
    else
      fail "Install Node 24 LTS from https://nodejs.org and re-run ./setup.sh."
    fi
  else
    fail "Install Node 24 LTS from https://nodejs.org (or 'nvm install 24') and re-run.
     Or use install.sh, which brings its own private copy of Node."
  fi
fi

step "Choosing a brain"
# Asked up front so the rest can run unattended. Same menu as every other
# installer — it lives in scripts/ai-setup.mjs, not duplicated per platform.
node scripts/ai-setup.mjs ask

step "Installing dependencies"
muted "A few minutes the first time. None of this is AI."
npm install --no-audit --no-fund || fail "npm install failed. Scroll up for the reason."

step "Setting up your brain"
node scripts/ai-setup.mjs apply || warn "Brain setup skipped — run 'npm run os:setup' any time."
node scripts/ai-deps.mjs ensure >/dev/null 2>&1 || true

step "Building and launching HQ"
npm run app || fail "The build failed. Run 'npm run doctor' — it names the cause."
