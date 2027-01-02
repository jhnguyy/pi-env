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
  withHostFile = file: homeWith { home.file.".config/pi/mcp.json" = file; };
  bridge.roam.mcp.servers.notes.command = "host-notes";
  fixtureVault = "/test/Fixture Vault";
  useXdg = { config, ... }: { xdg.configHome = "${config.home.homeDirectory}/.xdg"; };
  worker =
    homeWith
      {
        imports = [ useXdg ];
        programs.atuin.enable = true;
        home.sessionVariables = {
          ATUIN_CONFIG_DIR = "/test/atuin";
          ATUIN_DAEMON__SOCKET_PATH = "/test/atuin.sock";
          OTHER = "not exported";
        };
      }
      {
        roam.mcp.atuin.enable = true;
        roam.mcp.obsidian.vault = fixtureVault;
      };
  guidance = home {
    guidance.agy.enable = true;
    guidance.claude.enable = true;
    guidance.pi.enable = true;
    guidance.extraSkills.local-example = ./fixtures/local-example;
    guidance.roam.enable = true;
    guidance.extraInstructions = "Test local policy.";
  };
  runtime = homeWith useXdg { roam.enable = true; };
  theme = homeWith useXdg {
    roam.gruvbox.enable = true;
  };
  plugin =
    (if pkgs.stdenv.hostPlatform.isDarwin then ".config" else ".xdg") + "/pi/plugins/jnguy.gruvbox";
  supplied = pkgs.writeShellScriptBin "pi-roam" "echo host-provided";
  custom = home {
    roam.enable = true;
    roam.package = supplied;
  };
  workbench =
    homeWith
      {
        imports = [ useXdg ];
        programs.atuin.enable = true;
      }
      {
        roam.enable = true;
        roam.gruvbox.enable = true;
        roam.mcp.atuin.enable = true;
        roam.mcp.obsidian.vault = fixtureVault;
        guidance.roam.enable = true;
      };
  # Only the legacy file steps use the disposable HOME. Never switch the caller's Nix profile.
  linkFiles =
    cfg:
    assert cfg.home.fileActivator == "legacy";
    pkgs.writeShellScript "link-roam-files" ''
      set -eo pipefail
      ${cfg.lib.bash.initHomeManagerLib}
      export VERBOSE_ARG=""
      ${cfg.home.activation.checkLinkTargets.data}
      ${cfg.home.activation.linkGeneration.data}
    '';
  verify = pkgs.writeShellApplication {
    name = "verify-roam";
    runtimeInputs = [
      pkgs.bash
      pkgs.coreutils
      pkgs.diffutils
      pkgs.findutils
      pkgs.gettext
      pkgs.jq
    ];
    inheritPath = false;
    runtimeEnv = {
      base = runtime.home.activationPackage;
      enabled = workbench.home.activationPackage;
      installFiles = linkFiles workbench;
      restoreFiles = linkFiles runtime;
    };
    text = builtins.readFile ./verify-roam.sh;
  };
  rejects = cfg: !(builtins.tryEval cfg.home-files.drvPath).success;
  targets = config: map (file: file.target) (builtins.attrValues config.home.file);
in
# Check independent opt-ins even on platforms we cannot build here.
assert !(lib.any (lib.hasPrefix ".config/pi/") (targets disabled));
assert lib.all (target: !(builtins.elem target (targets (home cliHistory)))) [
  ".claude/CLAUDE.md"
  ".config/pi/AGENTS.md"
  ".gemini/config/plugins/pi-env"
  ".pi/agent/AGENTS.md"
];
assert !(lib.any (lib.hasPrefix ".config/pi/") (targets runtime));
assert !(builtins.elem plugin (targets runtime));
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
  roam.mcp.obsidian.vault = fixtureVault;
  roam.mcp.servers.notes.command = "competing-provider";
});
assert !(rejects (withHostFile { text = "{}"; } { }));
assert !(rejects (home bridge));
assert rejects (withHostFile { text = "{}"; } bridge);
assert rejects (withHostFile { source = pkgs.writeText "mcp.json" "{}"; } bridge);
assert rejects (home {
  roam.mcp.servers.empty.command = " \t";
});
assert rejects (home {
  roam.mcp.servers = {
    vault--read.command = "one";
    vault_read.command = "two";
  };
});
assert
  !(rejects (home {
    roam.mcp.servers = {
      vault-read.command = "one";
      Vault_read.command = "two";
    };
  }));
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
  # Run the generated argument vector, relocating only the vault into the disposable home.
  "$jq" -e --raw-output0 --arg vault ${lib.escapeShellArg fixtureVault} --arg home "$HOME" '
    .mcpServers.notes | select(.args[-1] == $vault) | .args[-1] |= ($home + .) | .command, .args[]
  ' "$mcp" > notes.argv
  mapfile -d "" -t notes < notes.argv
  mkdir -p "''${notes[-1]}"
  echo 'Local note' > "''${notes[-1]}/demo.md"
  "''${notes[@]}" <<'EOF' | "$jq" -es 'any(.[]; .id == 2 and (.result.content[0].text | fromjson | .content == "Local note\n"))'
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
  diff -r -x local-example ${../skills} "$pi/skills"
  agy=${guidance.home-files}/.gemini/config/plugins/pi-env
  for client in "$agy" ${guidance.home-files}/.claude ${guidance.home-files}/.pi/agent; do
    diff -r "$pi/skills" "$client/skills"
  done
  grep -Fxq "Local example" "$pi/skills/local-example/SKILL.md"
  for skill in "$agy"/skills/*; do test ! -L "$skill"; done
  cmp "$pi/AGENTS.md" "$agy/rules/AGENTS.md"
  cmp "$pi/AGENTS.md" ${guidance.home-files}/.pi/agent/AGENTS.md
  cmp "$pi/AGENTS.md" ${guidance.home-files}/.claude/CLAUDE.md
  # The review skill links to its sibling. Directory links must preserve that traversal.
  test -s "$pi/skills/review/../testing-practices/SKILL.md"
  ln -s ${verify} "$out"
''
