runtime=${1-}
if (( $# > 1 )) || [[ $# == 1 && ( $runtime != /* || ! -f $runtime || ! -x $runtime ) ]]; then
  echo 'Usage: verify-roam [absolute path to pi-roam]' >&2
  exit 2
fi

# Named servers discover shared plugins; --dir would bypass the links under test.
root=$(mktemp -d /tmp/pi-env.XXXXXXXX)
root=$(realpath "$root")
running=no
generation=
roam() {
  env -i HOME="$root" XDG_CONFIG_HOME="$root/.xdg" TMPDIR="$root/tmp" PATH="$PATH" \
    "${runtime:-$generation/home-path/bin/pi-roam}" "$@"
}

cleanup() {
  if [[ $running == yes ]] && ! roam stop >/dev/null 2>&1; then
    echo "Could not confirm shutdown; kept the test home at $root" >&2
    return 1
  fi
  rm -rf "$root"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
cd "$root"
mkdir tmp

switchFiles() {
  env -i HOME="$root" TMPDIR="$root/tmp" PATH="$PATH" \
    ${generation:+"oldGenPath=$generation"} newGenPath="$1" "$2"
  generation=$1
}

links() {
  find . -type l -printf '%p -> %l\0' | sort -z
}

start() {
  echo "Checking Roam $1"
  running=yes
  # Startup output can contain a sign-in link.
  roam start --host 127.0.0.1 --port 0 >/dev/null 2>&1
}

expectTheme() {
  roam plugin list --json | jq -e --argjson expected "$1" \
    '[.plugins[] | select(.name == "jnguy.gruvbox") | .state] == $expected' >/dev/null
}

stop() {
  roam stop >/dev/null 2>&1
  running=no
}

switchFiles "$base" "$restoreFiles"
roam paths --json | jq -e --arg root "$root/" \
  '(.config | startswith($root)) and all(.. | strings; startswith($root))' >/dev/null
start 'before enabling the workbench'
expectTheme '[]'
stop
links >tmp/before
switchFiles "$enabled" "$installFiles"
test -s .config/pi/AGENTS.md
test -s .config/pi/skills/review/SKILL.md
jq -e '.mcpServers | keys == ["atuin", "notes"]' .config/pi/mcp.json >/dev/null
start 'with the workbench'
expectTheme '["loaded"]'
roam plugin off jnguy.gruvbox >/dev/null
expectTheme '["off"]'
stop
start 'after restarting with Gruvbox disabled'
expectTheme '["off"]'
roam plugin on jnguy.gruvbox >/dev/null
expectTheme '["loaded"]'
stop
switchFiles "$base" "$restoreFiles"
links >tmp/after
cmp tmp/before tmp/after
start 'after restoring the previous files'
expectTheme '[]'
stop
echo 'Roam startup, Home Manager file activation and rollback passed.'
