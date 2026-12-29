{
  lib,
  stdenv,
  stdenvNoCC,
  fetchurl,
  autoPatchelfHook,
}:
let
  # Keep the JS, Node/esbuild and remote daemons from one stable release.
  # https://dl.earendil.com/pi-roam/stable/manifest.json
  release = lib.importJSON ./pi-roam-manifest.json;
  inherit (release) pieces;
  platforms = {
    x86_64-linux = "linux-x64";
    aarch64-linux = "linux-arm64";
    aarch64-darwin = "darwin-arm64";
  };
  host = platforms.${stdenv.hostPlatform.system};
  fetch =
    piece:
    fetchurl {
      url = "https://dl.earendil.com/pi-roam/stable/files/${piece.file}";
      inherit (piece) sha256;
    };
  license = fetchurl {
    url = "https://raw.githubusercontent.com/earendil-works/pi/${release.sha}/LICENSE";
    sha256 = "4780a6e9d4b2213784027092b8f305d49059728495fab1ddb93f3c6fb8b283c7";
  };
in
assert release.format == 2;
stdenvNoCC.mkDerivation {
  pname = "pi-roam";
  version = release.build;
  dontUnpack = true;
  # Do not rewrite signed Mach-O binaries or the daemons sent to other machines.
  dontFixup = true;
  nativeBuildInputs = lib.optionals stdenv.hostPlatform.isLinux [ autoPatchelfHook ];
  buildInputs = lib.optionals stdenv.hostPlatform.isLinux [ stdenv.cc.cc.lib ];
  installPhase = ''
    runHook preInstall
    root=$out/libexec/pi-roam
    mkdir -p "$out/bin" "$root/node" "$root/pi-env"
    tar -xf ${fetch pieces.pi-roam} -C "$root"
    tar -xf ${fetch pieces.node.${host}} -C "$root/node"
    for archive in ${lib.concatMapStringsSep " " fetch (builtins.attrValues pieces.piEnv)}; do
      tar -xf "$archive" -C "$root/pi-env"
    done
    ${lib.optionalString stdenv.hostPlatform.isLinux ''
      autoPatchelf "$root/node"
    ''}
    patchShebangs --host "$root/bin/pi-roam"
    ln -s "$root/bin/pi-roam" "$out/bin/pi-roam"
    install -Dm644 ${license} "$out/share/licenses/pi-roam/LICENSE"
    runHook postInstall
  '';
  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    export HOME="$TMPDIR/home"
    mkdir -p "$HOME"
    cd "$out/libexec/pi-roam"
    test "$(pi-env/pi-env-${host}/pi-env --version)" = "pi-env ${release.piEnv}"
    node/bin/node -e 'require("esbuild").transformSync("const x: number = 1", { loader: "ts" })'
    "$out/bin/pi-roam" paths --dir "$HOME/probe" --json
    runHook postInstallCheck
  '';
  meta = {
    mainProgram = "pi-roam";
    description = "Pi Roam standalone command-line runtime";
    platforms = builtins.attrNames platforms;
    license = lib.licenses.mit;
  };
}
