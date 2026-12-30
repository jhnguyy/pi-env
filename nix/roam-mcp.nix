{ node }:
{ config, lib, ... }:
let
  inherit (lib) types;
  cfg = config.pi-env.roam.mcp;
  reader = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../src/roam/notes/server.ts
      ../src/extensions/notes/domain.ts
      ../src/extensions/notes/obsidian-reader.ts
    ];
  };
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
    obsidian.vault = lib.mkOption {
      type = types.nullOr (types.addCheck types.externalPath (path: path != "/"));
      default = null;
      description = "Absolute path to a local vault for read-only Notes tools, or null to leave them off.";
    };
    servers = lib.mkOption {
      type = types.attrsOf (types.uniq server);
      default = { };
      description = "Worker stdio servers for ~/.config/pi/mcp.json. Do not put secrets in the Nix store.";
    };
  };

  config = {
    pi-env.roam.mcp.servers.notes = lib.mkIf (cfg.obsidian.vault != null) {
      command = lib.getExe node;
      args = [
        "${reader}/src/roam/notes/server.ts"
        cfg.obsidian.vault
      ];
    };
    home.file.".config/pi/mcp.json" = lib.mkIf (cfg.servers != { }) {
      text = builtins.toJSON { mcpServers = cfg.servers; };
    };
  };
}
