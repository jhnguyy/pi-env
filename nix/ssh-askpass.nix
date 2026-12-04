{ pkgs }:
pkgs.stdenvNoCC.mkDerivation {
  pname = "ssh-askpass";
  version = "0-unstable-2024-12-11";
  src = pkgs.fetchFromGitHub {
    owner = "theseal";
    repo = "ssh-askpass";
    rev = "5d4e581d4823bb12f01321a52f4c1611b361c035";
    sha256 = "02fh658z0wha6y60rhfbv8nivazkw8a5sflip711ifajhwxaz1h0";
  };
  dontBuild = true;
  installPhase = ''
    runHook preInstall
    install -Dm755 ssh-askpass $out/bin/ssh-askpass
    substituteInPlace $out/bin/ssh-askpass \
      --replace-fail '#!/usr/bin/env osascript' '#!/usr/bin/osascript'
    runHook postInstall
  '';
  meta = {
    description = "macOS dialogs for OpenSSH askpass prompts and security-key touch requests";
    homepage = "https://github.com/theseal/ssh-askpass";
    license = pkgs.lib.licenses.isc;
    mainProgram = "ssh-askpass";
    platforms = pkgs.lib.platforms.darwin;
  };
}
