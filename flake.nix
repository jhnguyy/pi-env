{
  description = "Portable Nix toolchain and Home Manager helpers for pi-env";

  inputs = {
    home-manager = {
      url = "github:nix-community/home-manager/release-26.11";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    hunk.url = "github:modem-dev/hunk/v0.24.1";
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    pi = {
      url = "github:earendil-works/pi/v1.11.0";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      home-manager,
      hunk,
      nixpkgs,
      pi,
      self,
    }:
    let
      toolchain = import ./nix/toolchain.nix { inherit hunk nixpkgs pi; };
      perSystem = nixpkgs.lib.genAttrs toolchain.systems (
        system:
        let
          pkgs = toolchain.pkgsFor system;
        in
        import ./nix/outputs.nix {
          inherit home-manager pkgs self;
          packages = toolchain.packagesFor pkgs;
        }
      );
    in
    {
      apps = nixpkgs.lib.mapAttrs (_: outputs: outputs.apps) perSystem;
      checks = nixpkgs.lib.mapAttrs (_: outputs: outputs.checks) perSystem;
      devShells = nixpkgs.lib.mapAttrs (_: outputs: outputs.devShells) perSystem;
      homeManagerModules.default = import ./nix/home-manager.nix {
        inherit (toolchain) packagesFor;
      };
      lib.themes.gruvbox = {
        palettes = builtins.mapAttrs (_: file: (builtins.fromJSON (builtins.readFile file)).vars) {
          dark = ./themes/gruvbox-dark.json;
          light = ./themes/gruvbox-light.json;
        };
        firefox.userChrome = import ./nix/firefox.nix self.lib.themes.gruvbox.palettes;
        ghostty.theme = "light:${./ghostty/themes/pi-env-gruvbox-light},dark:${./ghostty/themes/pi-env-gruvbox-dark}";
      };
      packages = nixpkgs.lib.mapAttrs (_: outputs: outputs.packages) perSystem;
    };
}
