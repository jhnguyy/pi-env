{
  packages,
  pkgs,
  self,
}:
let
  inherit (packages) node pi toolchain;
  guidance = import ./guidance-artifacts.nix { inherit pkgs self; };
  selectorEnv.PI_ENV_AGENT_DIR_SCRIPT = "${../setup/agent-dir.sh}";
  piLauncher = import ./pi-launcher.nix { inherit pkgs packages; };
  runtimeEnv = piLauncher.runtimeEnvironment;
  setupApp = pkgs.writeShellApplication {
    name = "pi-env-setup";
    runtimeInputs = [
      pkgs.nix
      toolchain
    ];
    runtimeEnv =
      runtimeEnv
      // selectorEnv
      // {
        PI_ENV_SETUP_MODE = "local-nix";
        PI_ENV_TOOLCHAIN = "${toolchain}";
      };
    text = builtins.readFile ./setup.sh;
  };
  bootstrapApp = pkgs.writeShellApplication {
    name = "pi-env-bootstrap";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.git
    ];
    runtimeEnv = selectorEnv // {
      PI_ENV_SETUP_COMMAND = pkgs.lib.getExe setupApp;
    };
    text = builtins.readFile ./bootstrap.sh;
  };
  roamGuidance = pkgs.runCommandLocal "roam-guidance" { allowedReferences = [ ]; } ''
    mkdir -p "$out/skills"
    cp ${guidance.agentGuidance} "$out/AGENTS.md"
    cp -R ${
      pkgs.lib.escapeShellArgs (map (name: "${../skills}/${name}") guidance.skillNames)
    } "$out/skills/"

    # Check the exported files even when building directly without the CLI toolchain.
    link=$(find "$out" -type l -print -quit)
    if [ -n "$link" ]; then
      echo "Roam guidance cannot ship a symbolic link: $link" >&2
      exit 1
    fi
    if grep -Fq -e '{{tools}}' -e '<!-- pi-env:' "$out/AGENTS.md"; then
      echo 'Roam cannot expand Pi CLI prompt markers in AGENTS.md' >&2
      exit 1
    fi
  '';
  verifyInstallApp = pkgs.writeShellApplication {
    name = "pi-env-verify-install";
    runtimeInputs = [ toolchain ];
    inherit runtimeEnv;
    text = builtins.readFile ./verify-install.sh;
  };
in
{
  apps = {
    bootstrap = {
      type = "app";
      program = pkgs.lib.getExe bootstrapApp;
    };
    default = {
      type = "app";
      program = pkgs.lib.getExe setupApp;
    };
    setup = {
      type = "app";
      program = pkgs.lib.getExe setupApp;
    };
    verify-install = {
      type = "app";
      program = pkgs.lib.getExe verifyInstallApp;
    };
  };
  checks.pi-package = pi;
  checks.roam-guidance = roamGuidance;
  checks.setup-tests = pkgs.runCommand "pi-env-setup-tests" {
    nativeBuildInputs = [
      node
      pkgs.bash
      pkgs.coreutils
      pkgs.findutils
      pkgs.gawk
      pkgs.git
      pkgs.gnugrep
      pkgs.gnused
    ];
    PI_ENV_NODE_BIN = "${node}/bin/node";
    PI_ENV_SETUP_SCRIPT = ../setup.sh;
    PI_ENV_SOURCE = self;
  } (builtins.readFile ./check-setup.sh);
  devShells.default = pkgs.mkShell (
    runtimeEnv
    // {
      packages = packages.toolchainPackages;
    }
  );
  packages = {
    default = toolchain;
    inherit (packages) atuin hunk pi tmux toolchain tools;
    agent-guidance = guidance.agentGuidance;
    roam-guidance = roamGuidance;
    agy-plugin = guidance.agyPlugin;
    openmono = pkgs.callPackage ./openmono.nix { };
    pi-launcher = piLauncher;
    build-tools = packages.buildTools;
  }
  // pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux (
    import ./builder-image.nix { inherit packages pkgs; }
  );
}
