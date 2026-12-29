{
  pkgs,
  homeManagerConfiguration,
  module,
}:
let
  inherit (pkgs) lib;
  home =
    guidance:
    (homeManagerConfiguration {
      inherit pkgs;
      modules = [
        module
        {
          home.username = "test";
          home.homeDirectory = if pkgs.stdenv.hostPlatform.isDarwin then "/Users/test" else "/home/test";
          home.stateVersion = "26.11";
          pi-env.guidance = guidance;
        }
      ];
    }).config;
  disabled = home { };
  enabled = home {
    roam.enable = true;
    extraInstructions = "Test local policy.";
  };
  targets = config: map (file: file.target) (builtins.attrValues config.home.file);
in
# Check destinations at evaluation time, including on platforms we cannot build here.
assert !(lib.any (lib.hasPrefix ".config/pi/") (targets disabled));
assert builtins.elem ".config/pi/AGENTS.md" (targets enabled);
assert lib.any (lib.hasPrefix ".config/pi/skills/") (targets enabled);
pkgs.runCommandLocal "check-roam-guidance" { } ''
  pi=${enabled.home-files}/.config/pi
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
