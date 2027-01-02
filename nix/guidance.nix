{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.pi-env.guidance;
  artifacts = import ./guidance-artifacts.nix {
    inherit pkgs;
    inherit (cfg) extraInstructions extraSkills;
  };
  guidanceFiles =
    dir: instructions:
    {
      "${dir}/${instructions}".source = artifacts.agentGuidance;
    }
    // builtins.listToAttrs (
      map (name: {
        name = "${dir}/skills/${name}";
        value.source = artifacts.skillSource name;
      }) artifacts.skillNames
    );
in
{
  options.pi-env.guidance = {
    extraSkills = lib.mkOption {
      type = lib.types.attrsOf lib.types.path;
      default = { };
      description = "Additional skill directories keyed by skill name, shared by all enabled guidance targets.";
    };
    extraInstructions = lib.mkOption {
      type = lib.types.lines;
      default = "";
      description = "Local instructions shared by enabled guidance targets. Do not include secrets: the text enters the Nix store.";
    };
    agy.enable = lib.mkEnableOption "global Antigravity CLI plugin (~/.gemini/config/plugins/pi-env/) bundling pi-env rules and skills";
    roam.enable = lib.mkEnableOption "global Pi Roam instructions and skills under ~/.config/pi/";
    claude.enable = lib.mkEnableOption "global Claude Code instructions (~/.claude/CLAUDE.md) and per-skill links under ~/.claude/skills/";
    pi.enable = lib.mkEnableOption "standalone Pi CLI guidance in ~/.pi/agent/ for homes without setup-managed pi-env prompts and skills";
  };

  config = lib.mkMerge [
    (lib.mkIf cfg.agy.enable {
      home.file.".gemini/config/plugins/pi-env".source = artifacts.agyPlugin;
    })
    (lib.mkIf cfg.claude.enable {
      home.file = guidanceFiles ".claude" "CLAUDE.md";
    })
    (lib.mkIf cfg.pi.enable {
      home.file = guidanceFiles ".pi/agent" "AGENTS.md";
    })
    (lib.mkIf cfg.roam.enable {
      home.file = guidanceFiles ".config/pi" "AGENTS.md";
    })
  ];
}
