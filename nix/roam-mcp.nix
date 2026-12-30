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
  # Roam's file-config.ts namesAlike compares tool prefixes, not the original aliases.
  toolPrefix =
    name:
    lib.concatMapStrings (part: if builtins.isList part then "_" else part) (
      builtins.split "[^A-Za-z0-9]+" name
    );
  server = types.submodule {
    options = {
      command = lib.mkOption { type = types.nonEmptyStr; };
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
    assertions = lib.mapAttrsToList (prefix: names: {
      assertion = builtins.length names == 1;
      message = "Roam MCP servers ${builtins.toJSON names} share the tool prefix '${prefix}'.";
    }) (builtins.groupBy toolPrefix (builtins.attrNames cfg.servers));
    pi-env.roam.mcp.servers.notes = lib.mkIf (cfg.obsidian.vault != null) {
      command = lib.getExe node;
      args = [
        "${reader}/src/roam/notes/server.ts"
        cfg.obsidian.vault
      ];
    };
    # A distinct key lets Home Manager reject a second writer instead of merging JSON as lines.
    home.file.pi-env-roam-mcp = lib.mkIf (cfg.servers != { }) {
      target = ".config/pi/mcp.json";
      text = builtins.toJSON { mcpServers = cfg.servers; };
    };
  };
}
