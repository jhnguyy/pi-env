# Named servers discover shared plugins; --dir would bypass the link under test.
root=$(mktemp -d /tmp/pi-env.XXXXXXXX)
roam() {
  env -i HOME="$root" XDG_CONFIG_HOME="$root/.xdg" TMPDIR="$root/tmp" PATH="$PATH" \
    "$profile/bin/pi-roam" "$@"
}

cleanup() {
  if [[ $running == yes ]] && ! roam stop >/dev/null 2>&1; then
    echo "Could not confirm shutdown; kept the test home at $root" >&2
    return 1
  fi
  rm -rf "$root"
}

running=no
trap cleanup EXIT
cd "$root"
mkdir tmp
roam paths --json | jq -e --arg root "$root/" \
  '(.config | startswith($root)) and all(.. | strings; startswith($root))' >/dev/null

probe() {
  echo "Checking Roam $1"
  running=yes
  roam start --host 127.0.0.1 --port 0 >/dev/null 2>&1
  roam plugin list --json | jq -e --argjson expected "$2" \
    '[.plugins[] | select(.name == "jnguy.gruvbox") | .state] == $expected' >/dev/null
  roam stop >/dev/null 2>&1
  running=no
}

probe 'before linking Gruvbox' '[]'
mkdir -p "$(dirname "$plugin")"
ln -s "$files/$plugin" "$plugin"
probe 'with Gruvbox' '["loaded"]'
unlink "$plugin"
probe 'after removing Gruvbox' '[]'
echo 'Roam startup, plugin discovery and removal passed.'
