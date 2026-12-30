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
  cliHistory = {
    enable = true;
    installTools = false;
    tmux.enable = false;
    atuin.enable = true;
  };
  managedHistory = homeWith { programs.atuin.daemon.enable = true; } (
    cliHistory // { roam.mcp.atuin.enable = true; }
  );
  conflictingHistory = homeWith {
    programs.atuin = {
      enable = true;
      daemon.enable = true;
      settings.daemon.autostart = true;
    };
  };
  worker =
    homeWith
      ({ config, ... }: {
        xdg.configHome = "${config.home.homeDirectory}/.xdg";
        programs.atuin.enable = true;
        home.sessionVariables = {
          ATUIN_CONFIG_DIR = "/test/atuin";
          ATUIN_DAEMON__SOCKET_PATH = "/test/atuin.sock";
          OTHER = "not exported";
        };
      })
      {
        roam.mcp.atuin.enable = true;
        roam.mcp.obsidian.vault = "/test/My Vault";
      };
  guidance = home {
    guidance.roam.enable = true;
    guidance.extraInstructions = "Test local policy.";
  };
  runtime = home { roam.enable = true; };
  theme = homeWith ({ config, ... }: { xdg.configHome = "${config.home.homeDirectory}/.xdg"; }) {
    roam.gruvbox.enable = true;
  };
  plugin =
    (if pkgs.stdenv.hostPlatform.isDarwin then ".config" else ".xdg") + "/pi/plugins/jnguy.gruvbox";
  supplied = pkgs.writeShellScriptBin "pi-roam" "echo host-provided";
  custom = home {
    roam.enable = true;
    roam.package = supplied;
  };
  verify = pkgs.writeShellApplication {
    name = "verify-roam";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.jq
    ];
    inheritPath = false;
    runtimeEnv = {
      profile = runtime.home.path;
      files = theme.home-files;
      inherit plugin;
    };
    text = builtins.readFile ./verify-roam.sh;
  };
  rejects = cfg: !(builtins.tryEval cfg.home-files.drvPath).success;
  targets = config: map (file: file.target) (builtins.attrValues config.home.file);
in
# Check independent opt-ins even on platforms we cannot build here.
assert !(lib.any (lib.hasPrefix ".config/pi/") (targets disabled));
assert !(lib.any (lib.hasPrefix ".config/pi/") (targets runtime));
assert builtins.elem ".config/pi/AGENTS.md" (targets guidance);
assert lib.any (lib.hasPrefix ".config/pi/skills/") (targets guidance);
assert rejects (home {
  roam.mcp.atuin.enable = true;
});
assert (home cliHistory).programs.atuin.settings.daemon.autostart;
assert !managedHistory.programs.atuin.settings.daemon.autostart;
assert !(worker.programs.atuin.settings ? daemon.autostart);
assert rejects (conflictingHistory cliHistory);
assert rejects (conflictingHistory {
  roam.mcp.atuin.enable = true;
});
assert lib.all
  (
    vault:
    rejects (home {
      roam.mcp.obsidian.vault = vault;
    })
  )
  [
    "relative"
    "/"
    "${pkgs.hello}/vault"
  ];
assert rejects (home {
  roam.mcp.obsidian.vault = "/test/notes";
  roam.mcp.servers.notes.command = "competing-provider";
});
assert builtins.elem ".config/pi/mcp.json" (targets worker);
assert builtins.elem plugin (targets theme);
assert !(builtins.elem defaultPackage theme.home.packages);
assert !(builtins.elem defaultPackage worker.home.packages);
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
  ${runtime.home.path}/bin/pi-roam plugin check ${theme.home-files}/${plugin}

  mcp=${worker.home-files}/.config/pi/mcp.json
  ${pkgs.bash}/bin/bash ${./check-roam-atuin.sh} "$mcp" ${pkgs.jq}/bin/jq
  jq=${pkgs.jq}/bin/jq
  "$jq" -e '.mcpServers.notes.args[1] == "/test/My Vault"' "$mcp"
  mkdir "$HOME/My Vault"
  echo 'Local note' > "$HOME/My Vault/demo.md"
  node=$("$jq" -er '.mcpServers.notes.command' "$mcp")
  entry=$("$jq" -er '.mcpServers.notes.args[0]' "$mcp")
  "$node" "$entry" "$HOME/My Vault" <<'EOF' | "$jq" -es 'any(.[]; .id == 2 and (.result.content[0].text | fromjson | .content == "Local note\n"))'
  {"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"probe","version":"1"}}}
  {"jsonrpc":"2.0","method":"notifications/initialized"}
  {"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"read","arguments":{"path":"demo.md"}}}
  EOF

  pi=${guidance.home-files}/.config/pi
  grep -Fxq 'Test local policy.' "$pi/AGENTS.md"
  if grep -Fq -e '{{tools}}' -e '<!-- pi-env:' "$pi/AGENTS.md"; then
    echo 'Roam cannot expand Pi CLI prompt markers in AGENTS.md' >&2
    exit 1
  fi
  diff -r ${../skills} "$pi/skills"
  # The review skill links to its sibling. Directory links must preserve that traversal.
  test -s "$pi/skills/review/../testing-practices/SKILL.md"
  ln -s ${verify} "$out"
''
