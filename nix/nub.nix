{ pkgs, node }:
let
  release = {
    version = "0.11.4";
    artifacts = {
      aarch64-darwin = {
        target = "darwin-arm64";
        sha256 = "759c110a620583c6146ab4e04debabe0c9bde44a2e0a510a834389465f71a1e6";
      };
      aarch64-linux = {
        target = "linux-arm64";
        sha256 = "12e61998e62a8b3594478daa6c0de791bf4027d8dda9400558a612834533bf4c";
      };
      x86_64-linux = {
        target = "linux-x64";
        sha256 = "7a19953c7631db702fc18cadd36678a1aa426f192e8a4e5a5a03777f65faf373";
      };
    };
  };
  artifact = release.artifacts.${pkgs.stdenv.hostPlatform.system};
  # Official binaries lack cargo-auditable metadata. These release-source locks
  # provide conservative scan inventories, not proof of compiled dependencies.
  workspaceLock = pkgs.fetchurl {
    url = "https://raw.githubusercontent.com/nubjs/nub/v${release.version}/Cargo.lock";
    sha256 = "b6bca8d7fb0ea45ceaabbbb10aaa2187e7af8fce9c2f4cb0598e3efd029f6e0c";
  };
  nativeLock = pkgs.fetchurl {
    url = "https://raw.githubusercontent.com/nubjs/nub/v${release.version}/crates/nub-native/Cargo.lock";
    sha256 = "3470663049f31cb0a2f532b675e1ccf5085becc4e83f7735473fe48bb6914afb";
  };
in
pkgs.stdenvNoCC.mkDerivation {
  pname = "nub";
  inherit (release) version;
  src = pkgs.fetchurl {
    url = "https://github.com/nubjs/nub/releases/download/v${release.version}/nub-${artifact.target}.tar.gz";
    sha256 = artifact.sha256;
  };
  sourceRoot = ".";
  nativeBuildInputs = pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [ pkgs.autoPatchelfHook ];
  buildInputs = pkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [ pkgs.stdenv.cc.cc.lib ];
  dontConfigure = true;
  dontBuild = true;
  dontStrip = true;
  installPhase = ''
    runHook preInstall
    install -Dm755 bin/nub "$out/bin/nub"
    ln -s nub "$out/bin/nubx"
    ln -s nub "$out/bin/nubr"
    install -Dm644 ${workspaceLock} "$out/share/nub/${release.version}/source/Cargo.lock"
    install -Dm644 ${nativeLock} "$out/share/nub/${release.version}/native/Cargo.lock"
    runHook postInstall
  '';
  doInstallCheck = true;
  nativeInstallCheckInputs = [ node ];
  installCheckPhase = ''
    runHook preInstallCheck
    export HOME="$TMPDIR/nub-home" XDG_CACHE_HOME="$TMPDIR/nub-cache" NUB_SELF_SHIM=0
    test "$("$out/bin/nub" --version)" = "v${release.version}"
    cat > "$TMPDIR/smoke.ts" <<'EOF'
    const value: number = 42;
    if (value !== 42) throw new Error("Nub TypeScript runner failed");
    EOF
    "$out/bin/nub" --no-check "$TMPDIR/smoke.ts"
    runHook postInstallCheck
  '';
  meta = {
    description = "Official precompiled Nub release; no local Rust build";
    license = pkgs.lib.licenses.mit;
    platforms = builtins.attrNames release.artifacts;
    mainProgram = "nub";
  };
}
