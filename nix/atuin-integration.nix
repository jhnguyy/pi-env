{ atuin }:
{ config, lib, ... }:
let
  cfg = config.pi-env.atuin;
  cli = config.pi-env.enable && cfg.enable;
  worker = config.pi-env.roam.mcp.atuin.enable;
  client = config.programs.atuin;
  vars = config.home.sessionVariables;
  configDir = "${config.xdg.configHome}/atuin";
  environment = {
    ATUIN_CONFIG_DIR = configDir;
    ATUIN_HOME = "${config.xdg.dataHome}/atuin";
    PI_CODING_AGENT_DIR = "${config.home.homeDirectory}/.pi/agent";
  };
  workerEnvironment = {
    ATUIN_CONFIG_DIR = vars.ATUIN_CONFIG_DIR or configDir;
  }
  // lib.filterAttrs (
    name: _:
    builtins.elem name [
      "ATUIN_HOME"
      "ATUIN_DAEMON__SOCKET_PATH"
    ]
  ) vars;
  server = env: {
    inherit env;
    command = lib.getExe client.package;
    args = [ "mcp" ];
  };
in
{
  options.pi-env = {
    atuin = {
      enable = lib.mkEnableOption ''
        local Atuin shell history through the pinned client, including bash
        commands Pi runs. See docs/atuin.md
      '';
      sync.enable = lib.mkEnableOption "automatic encrypted sync of Atuin history to the configured server";
      capture.enable = lib.mkEnableOption "Atuin terminal output and agent thread capture";
      mcp.enable = lib.mkEnableOption ''
        the `atuin` MCP server and its guidance in Pi. MCP results can reach the
        model provider
      '';
    };
    roam.mcp.atuin.enable = lib.mkEnableOption "local Atuin history tools for Roam workers";
  };

  config = {
    assertions = [
      {
        assertion =
          !config.pi-env.enable || cfg.enable || !(cfg.sync.enable || cfg.capture.enable || cfg.mcp.enable);
        message = "pi-env.atuin.{sync,capture,mcp}.enable require pi-env.atuin.enable.";
      }
      {
        assertion = !worker || client.enable;
        message = "pi-env.roam.mcp.atuin.enable requires programs.atuin.enable on the worker.";
      }
      {
        assertion = (cli || worker) && client.daemon.enable -> !(client.settings.daemon.autostart or false);
        message = "Disable Atuin daemon autostart when Home Manager owns the daemon.";
      }
    ];

    pi-env.roam.mcp.servers.atuin = lib.mkIf worker (server workerEnvironment);

    home.sessionVariables = lib.mkIf cli environment;
    home.file = lib.mkIf cli {
      ".pi/agent/extensions/atuin.ts".source = "${atuin}/share/atuin/pi/atuin.ts";
      ".pi/agent/extensions/pi-env-atuin.js" = lib.mkIf cfg.mcp.enable {
        text = ''
          export default function (pi) {
            pi.registerMcpServer("atuin", ${builtins.toJSON (server environment)});
            pi.on("before_agent_start", (event) => {
              event.systemPromptOptions.sections["historical-context"] = ${builtins.toJSON (builtins.readFile ./atuin-guidance.md)};
            });
          }
        '';
      };
    };
    programs.atuin = lib.mkIf cli {
      enable = true;
      package = lib.mkDefault atuin;
      settings = lib.mapAttrsRecursive (_: lib.mkDefault) (
        {
          auto_sync = cfg.sync.enable;
          daemon = {
            autostart = !client.daemon.enable;
            enabled = true;
          };
          output.enabled = cfg.capture.enable;
          pty_proxy.enabled = cfg.capture.enable;
          threads = {
            enabled = cfg.capture.enable;
            capture_tools = cfg.capture.enable;
          };
        }
        // lib.optionalAttrs cfg.sync.enable { sync.records = true; }
      );
    };
  };
}
