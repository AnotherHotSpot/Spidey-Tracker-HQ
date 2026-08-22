#!/usr/bin/env bash
# HQ uninstaller - macOS / Linux.
#
#   cd ~/HQ && ./uninstall.sh
#
# Shows everything HQ put on this machine, with sizes, and removes only what
# you pick. Nothing is deleted without you seeing the exact list first and
# typing the confirmation.
#
#   --dry-run   list what WOULD be removed and stop
#
# Ollama is treated as somebody else's software, because it might be: it is a
# general-purpose tool other apps use too, so it is always a separate question
# and never part of "remove HQ".
set -euo pipefail

HQ_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

# Refuse to run anywhere that isn't an HQ install. `rm -rf` on a mystery
# directory is exactly the accident this check exists to prevent.
if [ ! -f "$HQ_DIR/package.json" ] || ! grep -q '"name": "hq"' "$HQ_DIR/package.json"; then
  echo "  This doesn't look like an HQ folder: $HQ_DIR"
  exit 1
fi

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  B=$'\033[1m'; D=$'\033[2m'; G=$'\033[32m'; Y=$'\033[33m'; Z=$'\033[0m'
else
  B=''; D=''; G=''; Y=''; Z=''
fi

MAC_APP="$HOME/Applications/HQ.app"
LINUX_DESKTOP="$HOME/.local/share/applications/hq.desktop"
OLLAMA_DIR="$HOME/.ollama"

# Sizes in as few `du` passes as possible: called once per path it would walk
# node_modules (~40k files) eight times over and leave someone watching a blank
# screen. One invocation per NON-OVERLAPPING group, because `du -s parent child`
# silently prints only the parent - a nested path is skipped as already
# counted, which is why the first version of this reported "-" for everything
# inside the HQ folder. Results are looked up by exact path afterwards: macOS
# ships bash 3.2, which has no associative arrays.
echo ""
echo "  ${B}HQ - what is on this machine${Z}"
echo "  ${D}----------------------------${Z}"
printf '\n  %sMeasuring...%s' "$D" "$Z"

SIBLINGS=()
add_path() { [ -e "$1" ] && SIBLINGS+=("$1") || true; }
for p in "$HQ_DIR/data" "$HQ_DIR/node_modules" "$HQ_DIR/.next" "$HQ_DIR/.node" \
         "$MAC_APP" "$LINUX_DESKTOP" "$OLLAMA_DIR"; do
  add_path "$p"
done
SIZES="$(du -sk "$HQ_DIR" 2>/dev/null || true)"
if [ ${#SIBLINGS[@]} -gt 0 ]; then
  SIZES="$SIZES
$(du -sk "${SIBLINGS[@]}" 2>/dev/null || true)"
fi
# Nested inside data/, so it needs its own pass to get a number of its own.
if [ -d "$HQ_DIR/data/os/models" ]; then
  SIZES="$SIZES
$(du -sk "$HQ_DIR/data/os/models" 2>/dev/null || true)"
fi
printf '\r              \r'

human() { # KB -> a number a person can act on
  awk -v k="$1" 'BEGIN {
    if (k == "") { print "-" }
    else if (k >= 1048576) { printf "%.1f GB\n", k / 1048576 }
    else if (k >= 1024)    { printf "%d MB\n", k / 1024 }
    else                   { printf "%d KB\n", k }
  }'
}
size_of() {
  [ -e "$1" ] || { echo "-"; return; }
  human "$(printf '%s\n' "$SIZES" | awk -v p="$1" -F'\t' '$2 == p { print $1; exit }')"
}
row() { printf '    %-24s %-9s %s%s%s\n' "$1" "$(size_of "$2")" "$D" "$2" "$Z"; }

echo ""
row "HQ itself (code)"        "$HQ_DIR"
row "  your data"             "$HQ_DIR/data"
row "  dependencies"          "$HQ_DIR/node_modules"
row "  build output"          "$HQ_DIR/.next"
[ -d "$HQ_DIR/.node" ]        && row "  private Node.js" "$HQ_DIR/.node"
[ -d "$HQ_DIR/data/os/models" ] && row "  voice models" "$HQ_DIR/data/os/models"
[ -d "$MAC_APP" ]             && row "launcher" "$MAC_APP"
[ -f "$LINUX_DESKTOP" ]       && row "launcher" "$LINUX_DESKTOP"
[ -d "$OLLAMA_DIR" ]          && row "Ollama models" "$OLLAMA_DIR"
echo ""
echo "  ${D}That is the whole list. HQ writes nothing anywhere else - no system${Z}"
echo "  ${D}files, no registry, no login items, no services.${Z}"
echo ""

if [ "$DRY" = "1" ]; then
  echo "  ${D}--dry-run: nothing removed.${Z}"
  echo ""
  exit 0
fi

echo "  ${B}What would you like to remove?${Z}"
echo "    ${B}[1]${Z} Just the big rebuildable parts  ${D}- node_modules, build output,${Z}"
echo "        ${D}private Node. Keeps HQ and your data. Re-run ./setup.sh to restore.${Z}"
echo "    ${B}[2]${Z} All of HQ, but keep my data     ${D}- copies data/ next to the folder${Z}"
echo "        ${D}first, then removes everything else.${Z}"
echo "    ${B}[3]${Z} All of HQ and my data           ${D}- permanent.${Z}"
echo "    ${B}[Enter]${Z} Cancel"
echo ""
printf "  Choice [1/2/3]: "
read -r choice </dev/tty || choice=""

TARGETS=()
KEEP_DATA_TO=""
case "$choice" in
  1) TARGETS=("$HQ_DIR/node_modules" "$HQ_DIR/.next" "$HQ_DIR/.node") ;;
  2)
    KEEP_DATA_TO="$(dirname "$HQ_DIR")/HQ-data-$(date +%Y%m%d-%H%M%S)"
    TARGETS=("$HQ_DIR" "$MAC_APP" "$LINUX_DESKTOP")
    ;;
  3) TARGETS=("$HQ_DIR" "$MAC_APP" "$LINUX_DESKTOP") ;;
  *) echo ""; echo "  Cancelled - nothing removed."; echo ""; exit 0 ;;
esac

# Show the literal paths, then require the word. A y/n on a destructive action
# is too easy to hit by reflex.
echo ""
echo "  ${Y}These will be permanently deleted:${Z}"
for t in "${TARGETS[@]}"; do
  [ -e "$t" ] && echo "    $t"
done
[ -n "$KEEP_DATA_TO" ] && echo "  ${G}Your data will be copied to: $KEEP_DATA_TO${Z}"
echo ""
printf "  Type ${B}remove${Z} to confirm: "
read -r confirm </dev/tty || confirm=""
if [ "$confirm" != "remove" ]; then
  echo ""
  echo "  Cancelled - nothing removed."
  echo ""
  exit 0
fi

if [ -n "$KEEP_DATA_TO" ] && [ -d "$HQ_DIR/data" ]; then
  cp -R "$HQ_DIR/data" "$KEEP_DATA_TO"
  echo ""
  echo "  ${G}Data copied to $KEEP_DATA_TO${Z}"
fi

for t in "${TARGETS[@]}"; do
  [ -e "$t" ] || continue
  rm -rf "$t"
  echo "  removed  $t"
done

echo ""
if [ -d "$OLLAMA_DIR" ]; then
  # Separate question, separate confirmation: other software uses Ollama, and
  # the models are the largest thing on this list by far.
  echo "  ${B}Ollama is still installed${Z} ($(size_of "$OLLAMA_DIR") of models in $OLLAMA_DIR)."
  echo "  ${D}Other apps may use it. To remove it yourself:${Z}"
  echo "    ${D}rm -rf $OLLAMA_DIR${Z}"
  if [ "$(uname -s)" = "Darwin" ]; then
    echo "    ${D}brew uninstall ollama   (or drag Ollama.app to the Trash)${Z}"
  else
    echo "    ${D}sudo rm /usr/local/bin/ollama${Z}"
  fi
  echo ""
fi
echo "  ${G}Done.${Z}"
echo ""
