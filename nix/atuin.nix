{ pkgs }:
let
  release = {
    version = "18.29.0";
    artifacts = {
      aarch64-darwin = {
        target = "aarch64-apple-darwin";
        sha256 = "229223e86a7fa265c168e644a17452a63c56aaad5bed6682ed47e43aaa595ffd";
      };
      aarch64-linux = {
        target = "aarch64-unknown-linux-musl";
        sha256 = "1bd68ef35b39188d004664b5a66227f7fe2c73b599fdf5b4dfca0589fccd7b3c";
      };
      x86_64-darwin = {
        target = "x86_64-apple-darwin";
        sha256 = "2cfc8cc3da88a0995785c5dbc123ace9b6f71163f061cd3c59f0e49409c8da24";
      };
      x86_64-linux = {
        target = "x86_64-unknown-linux-musl";
        sha256 = "69b19c4b4eed11dcea413d1b43364cb0b31b649b9fc82ebd16d55b1f7e03eb74";
      };
    };
  };
  artifact = release.artifacts.${pkgs.stdenv.hostPlatform.system};
  name = "atuin-${artifact.target}";
in
pkgs.stdenvNoCC.mkDerivation {
  pname = "atuin";
  inherit (release) version;
  src = pkgs.fetchurl {
    url = "https://github.com/atuinsh/atuin/releases/download/v${release.version}/${name}.tar.gz";
    sha256 = artifact.sha256;
  };
  sourceRoot = name;
  dontConfigure = true;
  dontBuild = true;
  dontStrip = true;
  installPhase = ''
    runHook preInstall
    install -Dm755 atuin "$out/bin/atuin"
    install -Dm644 LICENSE "$out/share/licenses/atuin/LICENSE"
    # Setup opens local state even with --no-import. Keep it out of the output;
    # generate with the installed executable so the hook embeds its store path.
    setupDir="$TMPDIR/atuin-setup"
    mkdir -p "$setupDir/home" "$setupDir/run"
    env -i PATH="$PATH" TMPDIR="$TMPDIR" HOME="$setupDir/home" \
      XDG_RUNTIME_DIR="$setupDir/run" \
      ATUIN_CONFIG_DIR="$setupDir/config" \
      ATUIN_HOME="$setupDir/data" \
      ATUIN_DAEMON__SOCKET_PATH="$setupDir/run/atuin.sock" \
      PI_CODING_AGENT_DIR="$setupDir/pi" \
      "$out/bin/atuin" setup --only --agent-history --agents pi --no-import
    install -Dm644 "$setupDir/pi/extensions/atuin.ts" "$out/share/atuin/pi/atuin.ts"
    runHook postInstall
  '';
  meta = {
    description = "Atuin client pinned for native Pi threads, MCP, and output capture";
    license = pkgs.lib.licenses.mit;
    platforms = builtins.attrNames release.artifacts;
    mainProgram = "atuin";
  };
}
