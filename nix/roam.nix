{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.pi-env.roam;
  serverConfig = if pkgs.stdenv.hostPlatform.isDarwin then ".config" else config.xdg.configHome;
in
{
  options.pi-env.roam = {
    enable = lib.mkEnableOption "the standalone Pi Roam command (pi-roam)";
    gruvbox.enable = lib.mkEnableOption "the Gruvbox plugin for this user's Roam servers";
    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.callPackage ./pi-roam.nix { };
      defaultText = lib.literalExpression "pkgs.callPackage ./pi-roam.nix { }";
      description = "Package providing bin/pi-roam.";
    };
  };

  config = {
    home.file."${serverConfig}/pi/plugins/jnguy.gruvbox" = lib.mkIf cfg.gruvbox.enable {
      source = pkgs.callPackage ./roam-gruvbox.nix { };
    };
    assertions = lib.optionals cfg.enable [
      {
        assertion = lib.meta.availableOn pkgs.stdenv.hostPlatform cfg.package;
        message = "pi-env.roam.package must support ${pkgs.stdenv.hostPlatform.system}.";
      }
    ];
    home.packages = lib.optional cfg.enable cfg.package;
  };
}
