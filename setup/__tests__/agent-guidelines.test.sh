#!/usr/bin/env bash
set -euo pipefail

# shellcheck source=setup/__tests__/helpers.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/helpers.sh"

configure_pi() {
  run_configure pi "$ROOT" "$1" >/dev/null
}

test_setup_does_not_create_agent_guidelines() {
  local home
  home="$(with_temp_dir)/home"
  configure_pi "$home"
  [ ! -e "$home/.pi/agent/AGENTS.md" ] || fail 'setup created AGENTS.md'
}

test_setup_retires_only_the_old_managed_block() {
  local tmp home dir agents_file expected
  tmp="$(with_temp_dir)"
  home="$tmp/home"
  dir="$home/.pi/agent"
  agents_file="$dir/AGENTS.md"
  expected="$tmp/expected.md"
  mkdir -p "$dir"
  printf '%s\n' '# Local instructions' 'Keep this local rule.' \
    '<!-- pi-env:agent-guidelines:start -->' 'Old working standard' \
    '<!-- pi-env:agent-guidelines:end -->' \
    '<!-- pi-env:atuin-guidelines:start -->' 'Keep this history rule.' \
    '<!-- pi-env:atuin-guidelines:end -->' >"$agents_file"
  printf '%s\n' '# Local instructions' 'Keep this local rule.' '' \
    '<!-- pi-env:atuin-guidelines:start -->' 'Keep this history rule.' \
    '<!-- pi-env:atuin-guidelines:end -->' >"$expected"

  configure_pi "$home"
  assert_eq "$(sha256sum <"$agents_file")" "$(sha256sum <"$expected")" \
    'setup must remove only the old managed block'
  configure_pi "$home"
  assert_eq "$(sha256sum <"$agents_file")" "$(sha256sum <"$expected")" \
    'a repeated setup must not change AGENTS.md'
}

test_setup_does_not_create_agent_guidelines
test_setup_retires_only_the_old_managed_block

echo 'agent guideline tests passed'
