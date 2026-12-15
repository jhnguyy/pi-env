{
  config,
  lib,
  pkgs,
  ...
}:
let
  openmono = pkgs.callPackage ./openmono.nix { };
in
{
  options.pi-env.fonts.openmono.enable = lib.mkEnableOption "the OpenMono font families";

  # On macOS, Home Manager copies packaged fonts into ~/Library/Fonts/HomeManager;
  # Core Text ignores fonts symlinked into the Nix store.
  config = lib.mkIf config.pi-env.fonts.openmono.enable {
    home.packages = [ openmono ];
    fonts.fontconfig.enable = lib.mkIf pkgs.stdenv.hostPlatform.isLinux true;
  };
}
