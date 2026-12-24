{ self }:
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.pi-env.guidance;
  artifacts = import ./guidance-artifacts.nix { inherit pkgs self; };
in
{
  options.pi-env.guidance = {
    agy.enable = lib.mkEnableOption "global Antigravity CLI plugin (~/.gemini/config/plugins/pi-env/) bundling pi-env rules and skills";
    claude.enable = lib.mkEnableOption "global Claude Code instructions (~/.claude/CLAUDE.md) and per-skill links under ~/.claude/skills/";
  };

  config = lib.mkMerge [
    (lib.mkIf cfg.agy.enable {
      home.file.".gemini/config/plugins/pi-env".source = artifacts.agyPlugin;
    })
    (lib.mkIf cfg.claude.enable {
      home.file =
        {
          ".claude/CLAUDE.md".source = artifacts.agentGuidance;
        }
        // builtins.listToAttrs (
          map (name: {
            name = ".claude/skills/${name}";
            value.source = "${self}/skills/${name}";
          }) artifacts.skillNames
        );
    })
  ];
}
