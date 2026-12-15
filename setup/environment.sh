#!/usr/bin/env bash
# Environment detection and prerequisite reporting.

setup_detect_environment() {
  case "$(uname -s)" in
    Darwin) os_label="macOS" ;;
    Linux) os_label="Linux" ;;
    *) os_label="$(uname -s)" ;;
  esac

  is_devcontainer=0
  if [ -n "${DEVCONTAINER:-}" ] || [ -n "${REMOTE_CONTAINERS:-}" ] || [ -n "${CODESPACES:-}" ] || [ -f /.dockerenv ] || [ -f /run/.containerenv ]; then
    is_devcontainer=1
  fi

  virt_label="none"
  if command -v systemd-detect-virt >/dev/null 2>&1 && systemd-detect-virt --quiet 2>/dev/null; then
    virt_label="$(systemd-detect-virt 2>/dev/null || printf 'unknown')"
  fi

  case "$is_devcontainer:$virt_label" in
    1:*) context_label="devcontainer" ;;
    0:none) context_label="host" ;;
    0:*) context_label="vm/container:$virt_label" ;;
  esac
}

setup_check_prerequisites() {
  local node_bin
  node_bin=$(resolve_setup_node_bin) || exit 1
  section "Prerequisites"

  check_required_commands git nub
  ok "nub ($(nub --version 2>/dev/null | head -n 1))"
  ok "node ($node_bin)"
  setup_detect_environment

  echo "  —  platform: $os_label"
  echo "  —  context: $context_label"
  check_recommended_commands tmux gh rg
}
