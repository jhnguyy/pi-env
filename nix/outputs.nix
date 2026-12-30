{
  home-manager,
  packages,
  pkgs,
  self,
}:
let
  inherit (packages) node pi toolchain;
  guidance = import ./guidance-artifacts.nix { inherit pkgs; };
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
    verify-roam = {
      type = "app";
      meta.description = "Check Roam startup and Home Manager file rollback in a temporary home";
      program = "${self.checks.${pkgs.stdenv.hostPlatform.system}.roam}/bin/verify-roam";
    };
    verify-install = {
      type = "app";
      program = pkgs.lib.getExe verifyInstallApp;
    };
  };
  checks.pi-package = pi;
  checks.roam = import ./check-roam.nix {
    inherit pkgs;
    inherit (home-manager.lib) homeManagerConfiguration;
    module = self.homeManagerModules.default;
    defaultPackage = self.packages.${pkgs.stdenv.hostPlatform.system}.pi-roam;
  };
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
    agy-plugin = guidance.agyPlugin;
    pi-roam = pkgs.callPackage ./pi-roam.nix { };
    roam-gruvbox = pkgs.callPackage ./roam-gruvbox.nix { };
    openmono = pkgs.callPackage ./openmono.nix { };
    pi-launcher = piLauncher;
    build-tools = packages.buildTools;
  }
  // pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux (
    import ./builder-image.nix { inherit packages pkgs; }
  );
}
