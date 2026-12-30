set -euo pipefail
config=$1
jq=$2
"$jq" -e '.mcpServers.atuin | .args == ["mcp"] and .env == {
  ATUIN_CONFIG_DIR: "/test/atuin", ATUIN_DAEMON__SOCKET_PATH: "/test/atuin.sock"
}' "$config"
atuin=$("$jq" -er '.mcpServers.atuin.command' "$config")

export ATUIN_CONFIG_DIR="$TMPDIR/atuin-config" ATUIN_HOME="$TMPDIR/atuin-data"
export XDG_RUNTIME_DIR="$TMPDIR/run" ATUIN_DAEMON__SOCKET_PATH="$TMPDIR/run/atuin.sock"
export ATUIN_SESSION=00000000000000000000000000000001
mkdir -p "$ATUIN_CONFIG_DIR" "$ATUIN_HOME" "$XDG_RUNTIME_DIR"
printf 'auto_sync = false\n[daemon]\nenabled = false\n' > "$ATUIN_CONFIG_DIR/config.toml"
entry=$("$atuin" history start -- 'echo roam_history_probe')
"$atuin" history end --exit 0 "$entry"
"$atuin" mcp <<'EOF' | "$jq" -es 'any(.[]; .id == 2 and (.result.content[0].text | contains("echo roam_history_probe")))'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"probe","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"atuin_history","arguments":{"query":"roam_history_probe"}}}
EOF
