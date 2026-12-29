{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.pi-env.roam;
in
{
  options.pi-env.roam = {
    enable = lib.mkEnableOption "the standalone Pi Roam command (pi-roam)";
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.callPackage ./pi-roam.nix { };
      defaultText = lib.literalExpression "pkgs.callPackage ./pi-roam.nix { }";
      description = "Package providing bin/pi-roam.";
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = lib.meta.availableOn pkgs.stdenv.hostPlatform cfg.package;
        message = "pi-env.roam.package must support ${pkgs.stdenv.hostPlatform.system}.";
      }
    ];
    home.packages = [ cfg.package ];
  };
}
