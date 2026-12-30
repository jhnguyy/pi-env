{
  lib,
  callPackage,
  runCommand,
  woff2,
}:
let
  src = ../src/roam/gruvbox;
  manifest = lib.importJSON (src + "/plugin.json");
  openmono = callPackage ./openmono.nix { };
  light = (lib.importJSON ../themes/gruvbox-light.json).vars;
  dark = (lib.importJSON ../themes/gruvbox-dark.json).vars;
  # The palettes have different accent keys. Only colors the stylesheet uses need both variants.
  colors = lib.pipe (builtins.readFile (src + "/gruvbox.css")) [
    (builtins.split "var\\([[:space:]]*--gruvbox-([A-Za-z0-9_-]+)")
    (builtins.filter builtins.isList)
    (map builtins.head)
    lib.unique
    (map (name: "--gruvbox-${name}: light-dark(${light.${name}}, ${dark.${name}});"))
  ];
  package = {
    inherit (manifest) version description;
    name = "jnguy-roam-gruvbox";
    type = "module";
    license = "MIT";
    keywords = [ "pi-roam-plugin" ];
    peerDependencies."@earendil-works/pi-roam" = "^1.12.0";
    devDependencies."@earendil-works/pi-roam" = "1.12.0";
  };
in
runCommand "roam-gruvbox-${manifest.version}"
  {
    nativeBuildInputs = [ woff2 ];
    meta = {
      inherit (manifest) description;
      license = with lib.licenses; [
        mit
        ofl
      ];
      platforms = lib.platforms.all;
    };
  }
  ''
    mkdir -p "$out"
    cd "$out"
    cp ${src}/{plugin.json,README.md,web.tsx,gruvbox.css} .
    # Only the built plugin targets the Roam SDK, not the Pi CLI workspace.
    cp ${src}/plugin-tsconfig.json tsconfig.json
    cp ${../LICENSE} LICENSE
    cp ${../THIRD_PARTY_NOTICES.md} THIRD_PARTY_NOTICES.md
    cat > package.json <<'JSON'
    ${builtins.toJSON package}
    JSON
    cat > plugin.ts <<'TS'
    import { plugin } from "@earendil-works/pi-roam/v1";
    export const gruvboxPlugin = plugin("${manifest.name}");
    TS
    cat > palette.css <<'CSS'
    :root {
      ${lib.concatStringsSep "\n  " colors}
    }
    CSS
    cp ${openmono}/share/licenses/openmono/OpenMono/OFL.txt .
    for weight in Regular Bold; do
      cp ${openmono}/share/fonts/truetype/OpenMono-$weight.ttf "$TMPDIR/"
      woff2_compress "$TMPDIR/OpenMono-$weight.ttf"
      mv "$TMPDIR/OpenMono-$weight.woff2" .
    done
  ''
