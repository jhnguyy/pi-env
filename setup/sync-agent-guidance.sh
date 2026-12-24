#!/usr/bin/env bash
# Sync pi-env guidance templates and skills into Claude Code and Antigravity CLI global dirs.
# Use on hosts without Home Manager; NixOS/Home Manager hosts should use nix/guidance.nix.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$SCRIPT_DIR/.." && pwd)"
TARGET_HOME="${HOME}"
SYNC_CLAUDE=0
SYNC_AGY=0

usage() {
  cat <<'EOF'
Usage: sync-agent-guidance.sh [--claude] [--agy] [--all] [--home <dir>] [--repo <dir>]

Options:
  --claude      Sync ~/.claude/CLAUDE.md and per-skill links under ~/.claude/skills/
  --agy         Sync ~/.gemini/config/plugins/pi-env/
  --all         Sync both targets (default when neither --claude nor --agy is set)
  --home <dir>  Target home directory (default: $HOME)
  --repo <dir>  pi-env checkout path (default: parent of setup/)
  -h, --help    Show this help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --claude) SYNC_CLAUDE=1 ;;
    --agy) SYNC_AGY=1 ;;
    --all)
      SYNC_CLAUDE=1
      SYNC_AGY=1
      ;;
    --home)
      [ "$#" -ge 2 ] || { echo "Missing value for --home" >&2; exit 2; }
      TARGET_HOME="$2"
      shift
      ;;
    --repo)
      [ "$#" -ge 2 ] || { echo "Missing value for --repo" >&2; exit 2; }
      REPO="$2"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

if [ "$SYNC_CLAUDE" -eq 0 ] && [ "$SYNC_AGY" -eq 0 ]; then
  SYNC_CLAUDE=1
  SYNC_AGY=1
fi

REPO="$(cd "$REPO" && pwd)"
SKILLS_SRC="$REPO/skills"
SHARED_TPL="$REPO/setup/templates/APPEND_SYSTEM.md"
ROOT_TPL="$REPO/setup/templates/APPEND_SYSTEM_ROOT.md"

[ -f "$SHARED_TPL" ] || { echo "Missing template: $SHARED_TPL" >&2; exit 1; }
[ -f "$ROOT_TPL" ] || { echo "Missing template: $ROOT_TPL" >&2; exit 1; }
[ -d "$SKILLS_SRC" ] || { echo "Missing skills directory: $SKILLS_SRC" >&2; exit 1; }

trim_file() {
  awk '
    { lines[NR] = $0 }
    END {
      start = 1
      while (start <= NR && lines[start] ~ /^[[:space:]]*$/) start++
      end = NR
      while (end >= start && lines[end] ~ /^[[:space:]]*$/) end--
      for (i = start; i <= end; i++) print lines[i]
    }
  ' "$1"
}

write_guidance_file() {
  local dest="$1"
  mkdir -p "$(dirname "$dest")"
  {
    trim_file "$SHARED_TPL"
    printf '\n<root_guidance>\n'
    trim_file "$ROOT_TPL"
    printf '</root_guidance>\n'
  } > "$dest"
}

sync_skill_links() {
  local dest_dir="$1"
  local entry target skill_dir name
  mkdir -p "$dest_dir"

  # Prune only stale symlinks that previously pointed into this repo's skills/.
  for entry in "$dest_dir"/*; do
    [ -L "$entry" ] || continue
    target="$(readlink "$entry")"
    case "$target" in
      "$SKILLS_SRC"/*)
        [ -f "$target/SKILL.md" ] || rm "$entry"
        ;;
    esac
  done

  for skill_dir in "$SKILLS_SRC"/*; do
    [ -d "$skill_dir" ] && [ -f "$skill_dir/SKILL.md" ] || continue
    name="$(basename "$skill_dir")"
    ln -sfn "$skill_dir" "$dest_dir/$name"
  done
}

if [ "$SYNC_CLAUDE" -eq 1 ]; then
  write_guidance_file "$TARGET_HOME/.claude/CLAUDE.md"
  sync_skill_links "$TARGET_HOME/.claude/skills"
fi

if [ "$SYNC_AGY" -eq 1 ]; then
  plugin_dir="$TARGET_HOME/.gemini/config/plugins/pi-env"
  mkdir -p "$plugin_dir/rules"
  printf '{"name":"pi-env"}\n' > "$plugin_dir/plugin.json"
  write_guidance_file "$plugin_dir/rules/AGENTS.md"
  sync_skill_links "$plugin_dir/skills"
fi
