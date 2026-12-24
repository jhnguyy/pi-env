#!/usr/bin/env bash
set -euo pipefail

# shellcheck source=setup/__tests__/helpers.sh
source "$(cd "$(dirname "$0")" && pwd)/helpers.sh"

# Unknown option exits 2.
status=0
bash "$ROOT/setup/sync-agent-guidance.sh" --bogus >/dev/null 2>&1 || status=$?
assert_eq "$status" "2" "unknown option exit code"

# --claude syncs guidance and per-skill links without disturbing cloud/custom state or creating .gemini.
home="$(with_temp_dir)"
mkdir -p "$home/.claude/skills/synced/cloud-skill" "$home/.claude/skills/custom-skill"
printf 'cloud\n' > "$home/.claude/skills/synced/cloud-skill/SKILL.md"
printf 'custom\n' > "$home/.claude/skills/custom-skill/SKILL.md"
printf '{"theme":"dark"}\n' > "$home/.claude/settings.json"

bash "$ROOT/setup/sync-agent-guidance.sh" --claude --home "$home" --repo "$ROOT"

assert_file_contains "$home/.claude/CLAUDE.md" "<secrets>"
assert_file_contains "$home/.claude/CLAUDE.md" "<root_guidance>"
assert_file_contains "$home/.claude/CLAUDE.md" "</root_guidance>"
assert_eq "$(readlink "$home/.claude/skills/communication-guidelines")" "$ROOT/skills/communication-guidelines" "claude skill symlink"
[ -f "$home/.claude/skills/communication-guidelines/SKILL.md" ] || fail "claude skill SKILL.md missing"
[ -f "$home/.claude/skills/synced/cloud-skill/SKILL.md" ] || fail "cloud skill touched"
[ -f "$home/.claude/skills/custom-skill/SKILL.md" ] || fail "custom skill touched"
assert_file_contains "$home/.claude/settings.json" '"theme":"dark"'
[ ! -e "$home/.gemini" ] || fail "--claude should not create ~/.gemini"

# --agy builds plugin dir while preserving unrelated global config and plugins.
mkdir -p "$home/.gemini/config/plugins/other-plugin"
printf '{"ok":true}\n' > "$home/.gemini/config/config.json"
printf '{"mcpServers":{}}\n' > "$home/.gemini/config/mcp_config.json"
printf '{"name":"other-plugin"}\n' > "$home/.gemini/config/plugins/other-plugin/plugin.json"

bash "$ROOT/setup/sync-agent-guidance.sh" --agy --home "$home" --repo "$ROOT"

plugin_dir="$home/.gemini/config/plugins/pi-env"
assert_eq "$(cat "$plugin_dir/plugin.json")" '{"name":"pi-env"}' "agy plugin.json"
assert_file_contains "$plugin_dir/rules/AGENTS.md" "<secrets>"
assert_file_contains "$plugin_dir/rules/AGENTS.md" "<root_guidance>"
[ -f "$plugin_dir/skills/communication-guidelines/SKILL.md" ] || fail "agy skill SKILL.md missing"
assert_file_contains "$home/.gemini/config/config.json" '"ok":true'
assert_file_contains "$home/.gemini/config/mcp_config.json" '"mcpServers":{}'
[ -f "$home/.gemini/config/plugins/other-plugin/plugin.json" ] || fail "other plugin touched"

# Re-run prunes dangling repo skill symlinks while keeping unrelated symlinks intact.
ln -s "$ROOT/skills/removed-skill" "$plugin_dir/skills/removed-skill"
ln -s /tmp/somewhere "$plugin_dir/skills/external"

bash "$ROOT/setup/sync-agent-guidance.sh" --agy --home "$home" --repo "$ROOT"

[ ! -L "$plugin_dir/skills/removed-skill" ] || fail "stale repo skill symlink was not pruned"
[ -L "$plugin_dir/skills/external" ] || fail "unrelated symlink was removed"
assert_eq "$(readlink "$plugin_dir/skills/external")" "/tmp/somewhere" "unrelated symlink target changed"
