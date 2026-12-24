#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
cd "$ROOT"

# Resolve the real test runner Node once, before individual tests mutate HOME or
# PATH to simulate setup scenarios. This keeps shell tests aligned with the
# repository-declared Node version instead of falling back to a host /bin/node.
# shellcheck source=setup/node-runtime.sh
source "$ROOT/setup/node-runtime.sh"
if [ -z "${PI_ENV_TEST_NODE_BIN:-}" ]; then
  PI_ENV_TEST_NODE_BIN=$(pi_env_select_node_bin "$ROOT")
  export PI_ENV_TEST_NODE_BIN
fi

SETUP_TESTS=(
  setup/__tests__/settings-reset.test.sh
  setup/__tests__/managed-settings.test.sh
  setup/__tests__/append-system.test.sh
  setup/__tests__/sync-agent-guidance.test.sh
  setup/__tests__/setup-options.test.sh
  setup/__tests__/node-policy.test.sh
  setup/__tests__/repo-hooks.test.sh
  setup/__tests__/worktree-init.test.sh
  setup/__tests__/node-resolution.test.sh
  setup/__tests__/pi-cli-wrapper.test.sh
  setup/__tests__/home-manager-sync.test.sh
  setup/__tests__/verify-install.test.sh
  setup/__tests__/effect-runtime.test.sh
)

# Tests set their own agent directory, Pi package, and Home Manager inputs. A Home Manager
# session exports personal values for these, so remove them before each test.
CALLER_STATE=(
  PI_AGENT_DIR PI_CODING_AGENT_DIR SETTINGS_FILE
  PI_PACKAGE_DIR PI_ENV_PI_EXECUTABLE PI_ENV_CLI_MANAGED_BY_NIX
  PI_ENV_HOME_MANAGER_FLAKE PI_ENV_HOME_MANAGER_INPUT
)
UNSET_CALLER_STATE=()
for name in "${CALLER_STATE[@]}"; do UNSET_CALLER_STATE+=(-u "$name"); done

JOBS="${PI_ENV_TEST_JOBS:-4}"
if ! [[ "$JOBS" =~ ^[1-9][0-9]*$ ]]; then
  echo "Invalid PI_ENV_TEST_JOBS: $JOBS" >&2
  exit 2
fi

LOG_DIR=$(mktemp -d "${TMPDIR:-/tmp}/pi-env-setup-tests.XXXXXX")
cleanup() {
  rm -rf "$LOG_DIR"
}
trap cleanup EXIT

run_one() {
  local idx="$1"
  local test_script="$2"
  local out_file="$LOG_DIR/$idx.out"
  local status_file="$LOG_DIR/$idx.status"
  local started_at=$SECONDS
  local status=0
  if env "${UNSET_CALLER_STATE[@]}" bash "$test_script" >"$out_file" 2>&1; then
    status=0
  else
    status=$?
  fi
  printf '%d %d\n' "$status" "$((SECONDS - started_at))" >"$status_file"
}

pids=()
running=0
for idx in "${!SETUP_TESTS[@]}"; do
  run_one "$idx" "${SETUP_TESTS[$idx]}" &
  pids+=("$!")
  running=$((running + 1))
  if [ "$running" -ge "$JOBS" ]; then
    wait "${pids[0]}" || true
    pids=("${pids[@]:1}")
    running=$((running - 1))
  fi
done
for pid in "${pids[@]}"; do
  wait "$pid" || true
done

failed=0
for idx in "${!SETUP_TESTS[@]}"; do
  test_script="${SETUP_TESTS[$idx]}"
  read -r status elapsed <"$LOG_DIR/$idx.status"
  printf '\nsetup-test: start %s\n' "$test_script"
  cat "$LOG_DIR/$idx.out"
  printf 'setup-test: end %s status=%d elapsed=%ds\n' "$test_script" "$status" "$elapsed"
  if [ "$status" -ne 0 ] && [ "$failed" -eq 0 ]; then
    failed="$status"
  fi
done

exit "$failed"
