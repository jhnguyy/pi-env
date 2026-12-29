{
  pkgs,
  homeManagerConfiguration,
  module,
  defaultPackage,
}:
let
  inherit (pkgs) lib;
  home =
    options:
    (homeManagerConfiguration {
      inherit pkgs;
      modules = [
        module
        {
          home.username = "test";
          home.homeDirectory = if pkgs.stdenv.hostPlatform.isDarwin then "/Users/test" else "/home/test";
          home.stateVersion = "26.11";
          manual.manpages.enable = false;
          pi-env = options;
        }
      ];
    }).config;
  disabled = home { };
  guidance = home {
    guidance.roam.enable = true;
    guidance.extraInstructions = "Test local policy.";
  };
  runtime = home { roam.enable = true; };
  supplied = pkgs.writeShellScriptBin "pi-roam" "echo host-provided";
  custom = home {
    roam.enable = true;
    roam.package = supplied;
  };
  targets = config: map (file: file.target) (builtins.attrValues config.home.file);
in
# Check independent opt-ins even on platforms we cannot build here.
assert !(lib.any (lib.hasPrefix ".config/pi/") (targets disabled));
assert !(lib.any (lib.hasPrefix ".config/pi/") (targets runtime));
assert builtins.elem ".config/pi/AGENTS.md" (targets guidance);
assert lib.any (lib.hasPrefix ".config/pi/skills/") (targets guidance);
assert !(builtins.elem defaultPackage disabled.home.packages);
assert !(builtins.elem defaultPackage guidance.home.packages);
assert builtins.elem defaultPackage runtime.home.packages;
assert builtins.elem supplied custom.home.packages;
assert !(builtins.elem defaultPackage custom.home.packages);
pkgs.runCommandLocal "check-roam" { } ''
  export HOME="$TMPDIR/home" XDG_CONFIG_HOME="$TMPDIR/config"
  mkdir -p "$HOME"
  ${runtime.home.path}/bin/pi-roam paths --json > paths.json
  ${pkgs.jq}/bin/jq -e --arg config "${
    if pkgs.stdenv.hostPlatform.isDarwin then "$HOME/.config" else "$XDG_CONFIG_HOME"
  }" \
    '.config == ($config + "/pi/server/default")' paths.json
  test "$(${custom.home.path}/bin/pi-roam)" = host-provided

  pi=${guidance.home-files}/.config/pi
  grep -Fxq 'Test local policy.' "$pi/AGENTS.md"
  if grep -Fq -e '{{tools}}' -e '<!-- pi-env:' "$pi/AGENTS.md"; then
    echo 'Roam cannot expand Pi CLI prompt markers in AGENTS.md' >&2
    exit 1
  fi
  diff -r ${../skills} "$pi/skills"
  # The review skill links to its sibling. Directory links must preserve that traversal.
  test -s "$pi/skills/review/../testing-practices/SKILL.md"
  touch "$out"
''
