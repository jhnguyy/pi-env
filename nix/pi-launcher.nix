{
  pkgs,
  packages,
}:
let
  runtimeEnvironment = {
    NODE_EXECUTABLE = "${packages.node}/bin/node";
    PI_ENV_NODE_BIN = "${packages.node}/bin/node";
    PI_ENV_PI_EXECUTABLE = pkgs.lib.getExe packages.pi;
    PI_PACKAGE_DIR = "${packages.pi}/lib/pi/node_modules/@earendil-works/pi-coding-agent";
  };
in
pkgs.writeShellApplication {
  name = "pi";
  runtimeInputs = [ packages.tmux ];
  runtimeEnv = {
    DEFAULT_PI_PACKAGE_DIR = runtimeEnvironment.PI_PACKAGE_DIR;
    # The packaged Pi executable owns its entrypoint; this field is portable-only.
    PI_PACKAGE_ENTRY = "";
    PI_EXECUTABLE = runtimeEnvironment.PI_ENV_PI_EXECUTABLE;
    NODE_BIN = runtimeEnvironment.PI_ENV_NODE_BIN;
  };
  derivationArgs.passthru = { inherit runtimeEnvironment; };
  text = builtins.readFile ../setup/templates/pi-launcher.sh;
}
