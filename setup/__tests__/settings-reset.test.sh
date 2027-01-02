#!/usr/bin/env bash
# Exercise settings ownership without provisioning dependencies or running hooks.
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/helpers.sh"
source "$ROOT/setup/options.sh"
source "$ROOT/setup/context.sh"
NODE=$(node_bin)
TMP=$(with_temp_dir)

# Exact bytes, including the trailing newline: the sentinel keeps $(...) from stripping it.
same_bytes() {
  [ "$(cat "$1"; printf x)" = "$2"$'\n'x ]
}

export HOME="$TMP/home"
export XDG_CONFIG_HOME="$HOME/.config"
unset PI_AGENT_DIR
export PI_CODING_AGENT_DIR="$TMP/selected-agent"
UNSELECTED='{"defaultThinkingLevel":"high"}'
mkdir -p "$HOME/.pi/agent" "$PI_CODING_AGENT_DIR"
printf '%s\n' "$UNSELECTED" > "$HOME/.pi/agent/settings.json"

setup_init_context "$ROOT/setup"
export REPO SETTINGS_FILE="$PI_AGENT_DIR/settings.json" PI_ENV_SETUP_MODE=portable
configure() {
  setup_parse_args "$@" --no-terminal --no-repo-hooks --no-home-manager
  quiet "$NODE" "$ROOT/setup/configure.mjs" pi "$NODE"
}

configure
for file in SYSTEM.md APPEND_SYSTEM.md APPEND_SYSTEM_ROOT.md AGENTS.md; do
  [ ! -e "$PI_AGENT_DIR/$file" ] || fail "default setup wrote $file"
done
INITIAL=$(cat "$SETTINGS_FILE")
PERSONAL='{"defaultModel": "personal", "theme": "personal-theme", "packages": ["npm:personal-package"],
  "httpIdleTimeoutMs": 0, "retry": {"enabled": false, "maxAgentDelayMs": 5000, "provider": {"maxRetries": 4, "keep": true}}}'
printf '%s\n' "$PERSONAL" > "$SETTINGS_FILE"
configure
NORMAL=$(cat "$SETTINGS_FILE")
configure --reset
RESET=$(cat "$SETTINGS_FILE")
configure
RERUN=$(cat "$SETTINGS_FILE")
configure --guidance
for file in SYSTEM.md APPEND_SYSTEM.md APPEND_SYSTEM_ROOT.md; do
  [ -s "$PI_AGENT_DIR/$file" ] || fail "opt-in did not install $file"
done
"$NODE" -e 'require("node:assert/strict").equal(require(process.argv[1]).packages[0].skills, undefined)' "$SETTINGS_FILE"
printf "%s\n" "Personal prompt" > "$PI_AGENT_DIR/APPEND_SYSTEM.md"
configure
assert_eq "$(cat "$PI_AGENT_DIR/APPEND_SYSTEM.md")" "Personal prompt" "ordinary setup leaves prompts alone"

PRIMARY_REPO=$(git -C "$ROOT" worktree list --porcelain | awk '/^worktree / && !found { print substr($0, 10); found = 1 }')
INITIAL="$INITIAL" PERSONAL="$PERSONAL" NORMAL="$NORMAL" RESET="$RESET" RERUN="$RERUN" \
  PRIMARY_REPO="$PRIMARY_REPO" "$NODE" --input-type=module - "$ROOT/setup/managed-settings-core.mjs" <<'JS'
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
const { initialSettings, managedSettings } = await import(process.argv[2]);
const env = process.env;
const [personal, normal, reset] = [env.PERSONAL, env.NORMAL, env.RESET].map((text) => JSON.parse(text));
const sources = (settings) => settings.packages.map((entry) => {
  const source = typeof entry === "string" ? entry : entry.source;
  return source.startsWith("npm:") ? source : path.resolve(path.dirname(env.SETTINGS_FILE), source);
}).sort();
const withoutPackages = ({ packages, ...rest }) => rest;

// Normal setup keeps personal choices, including unmanaged keys inside managed objects, and
// replaces only managed keys. The expectation is written out rather than derived from setup.
assert.deepEqual(withoutPackages(normal), {
  defaultModel: 'personal', theme: 'personal-theme',
  httpIdleTimeoutMs: managedSettings.httpIdleTimeoutMs,
  retry: { ...managedSettings.retry, maxAgentDelayMs: 5000,
    provider: { ...managedSettings.retry.provider, keep: true } },
});
assert.deepEqual(sources(normal), [...personal.packages, env.PRIMARY_REPO].sort());
// Reset and fresh setup produce the baseline with only pi-env; reruns keep it.
assert.deepEqual(withoutPackages(reset), { ...initialSettings(), ...managedSettings });
assert.deepEqual(sources(reset), [env.PRIMARY_REPO]);
assert.deepEqual(reset.packages[0].skills, []);
assert.deepEqual(JSON.parse(env.INITIAL), reset);
assert.deepEqual(JSON.parse(env.RERUN), reset);
// Reset backs up the exact file it replaced.
const backups = fs.readdirSync(env.PI_AGENT_DIR).filter((name) => name.startsWith('settings.json.backup-'));
assert.deepEqual(backups.map((name) => fs.readFileSync(path.join(env.PI_AGENT_DIR, name), 'utf8')), [`${env.NORMAL}\n`]);
JS

for args in "" --reset; do
  printf '%s\n' "$PERSONAL" > "$SETTINGS_FILE"
  if "$NODE" "$ROOT/setup/apply-managed-settings.mjs" "$SETTINGS_FILE" "$TMP/missing-repo" $args 2>/dev/null; then
    fail "registration failure should fail (${args:-normal})"
  fi
  same_bytes "$SETTINGS_FILE" "$PERSONAL" || fail "registration failure did not restore exact settings (${args:-normal})"
done

# The baseline provider follows stored auth types: openai first, then openai-codex, else openai.
for case in 'openai:{"openai":{"type":"oauth"},"openai-codex":{"type":"oauth"}}' \
  'openai-codex:{"openai-codex":{"type":"api_key"}}' 'openai:{"openai-codex":{"type":"unknown"}}'; do
  printf '%s\n' "${case#*:}" > "$PI_AGENT_DIR/auth.json"
  configure --reset
  assert_eq "$("$NODE" -p 'require(process.argv[1]).defaultProvider' "$SETTINGS_FILE")" "${case%%:*}" \
    "baseline provider for auth ${case#*:}"
done

if PI_AGENT_DIR="$HOME/.pi/agent" PI_CODING_AGENT_DIR="$TMP/selected-agent" "$ROOT/setup.sh" --reset --help >/dev/null 2>&1; then
  fail 'conflicting agent directories must fail before provisioning or writes'
fi
same_bytes "$HOME/.pi/agent/settings.json" "$UNSELECTED" || fail 'setup changed the unselected settings'
echo "settings reset tests passed"
