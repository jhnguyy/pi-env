{
  pkgs,
  homeManagerConfiguration,
  module,
  defaultPackage,
}:
let
  inherit (pkgs) lib;
  homeWith =
    extra: options:
    (homeManagerConfiguration {
      inherit pkgs;
      modules = [
        module
        extra
        {
          home.username = "test";
          home.homeDirectory = if pkgs.stdenv.hostPlatform.isDarwin then "/Users/test" else "/home/test";
          home.stateVersion = "26.11";
          manual.manpages.enable = false;
          pi-env = options;
        }
      ];
    }).config;
  home = homeWith { };
  disabled = home { };
  history = homeWith {
    programs.atuin.enable = true;
    home.sessionVariables = {
      ATUIN_CONFIG_DIR = "/test/atuin";
      ATUIN_DAEMON__SOCKET_PATH = "/test/atuin.sock";
      OTHER = "not exported";
    };
  } { roam.mcp.atuin.enable = true; };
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
assert !(builtins.tryEval (home { roam.mcp.atuin.enable = true; }).home-files.drvPath).success;
assert !(builtins.elem defaultPackage history.home.packages);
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

  ${pkgs.bash}/bin/bash ${./check-roam-atuin.sh} ${history.home-files}/.config/pi/mcp.json ${pkgs.jq}/bin/jq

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
