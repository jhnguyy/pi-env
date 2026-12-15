{
  config,
  lib,
  pkgs,
  ...
}:
let
  openmono = pkgs.callPackage ./openmono.nix { };
  inherit (pkgs.stdenv.hostPlatform) isDarwin isLinux;
in
{
  options.pi-env.fonts.openmono.enable = lib.mkEnableOption "the OpenMono font families";

  config = lib.mkIf config.pi-env.fonts.openmono.enable (lib.mkMerge [
    (lib.mkIf isDarwin {
      home.file."Library/Fonts" = {
        source = "${openmono}/share/fonts/truetype";
        recursive = true;
      };
    })
    (lib.mkIf isLinux {
      home.packages = [ openmono ];
      fonts.fontconfig.enable = true;
    })
  ]);
}
