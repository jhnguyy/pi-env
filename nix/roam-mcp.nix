{ config, lib, ... }:
let
  inherit (lib) types;
  cfg = config.pi-env.roam.mcp;
  atuin = config.programs.atuin;
  vars = config.home.sessionVariables;
  server = types.submodule {
    options = {
      command = lib.mkOption { type = types.str; };
      args = lib.mkOption {
        type = types.listOf types.str;
        default = [ ];
      };
      env = lib.mkOption {
        type = types.attrsOf types.str;
        default = { };
      };
    };
  };
in
{
  options.pi-env.roam.mcp = {
    atuin.enable = lib.mkEnableOption "local Atuin history tools for Roam workers";
    servers = lib.mkOption {
      type = types.attrsOf (types.uniq server);
      default = { };
      description = "Worker stdio servers for ~/.config/pi/mcp.json. Do not put secrets in the Nix store.";
    };
  };

  config = {
    assertions = lib.optionals cfg.atuin.enable [
      {
        assertion = atuin.enable;
        message = "pi-env.roam.mcp.atuin.enable requires programs.atuin.enable on the worker.";
      }
      {
        assertion = !(atuin.daemon.enable && (atuin.settings.daemon.autostart or false));
        message = "Disable Atuin daemon autostart when Home Manager owns the daemon.";
      }
    ];
    pi-env.roam.mcp.servers.atuin = lib.mkIf cfg.atuin.enable {
      command = lib.getExe atuin.package;
      args = [ "mcp" ];
      env = {
        ATUIN_CONFIG_DIR = vars.ATUIN_CONFIG_DIR or "${config.xdg.configHome}/atuin";
      }
      // lib.filterAttrs (
        name: _:
        builtins.elem name [
          "ATUIN_HOME"
          "ATUIN_DAEMON__SOCKET_PATH"
        ]
      ) vars;
    };
    home.file.".config/pi/mcp.json" = lib.mkIf (cfg.servers != { }) {
      text = builtins.toJSON { mcpServers = cfg.servers; };
    };
  };
}
