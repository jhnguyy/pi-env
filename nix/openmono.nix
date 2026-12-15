{
  lib,
  stdenvNoCC,
  fetchurl,
  unzip,
}:

stdenvNoCC.mkDerivation (finalAttrs: {
  pname = "openmono";
  version = "1.002";

  src = fetchurl {
    url = "https://github.com/anomalyco/openmono/releases/download/v${finalAttrs.version}/OpenMonoAll-${finalAttrs.version}.zip";
    hash = "sha256-fi2D/WhQQ/wD8dc3kfCqi6PEgdEeMTdwFPnI8n6MOg4=";
  };
  nativeBuildInputs = [ unzip ];
  sourceRoot = ".";
  dontBuild = true;

  installPhase = ''
    runHook preInstall

    for family in OpenMono OpenMonoNerd OpenMonoKinky; do
      srcDir="$family-${finalAttrs.version}"
      licenseDir="$out/share/licenses/${finalAttrs.pname}/$family"
      install -Dm644 -t "$out/share/fonts/truetype" "$srcDir"/ttf/*.ttf
      install -Dm644 -t "$licenseDir" "$srcDir/OFL.txt"
    done

    nerdDir="OpenMonoNerd-${finalAttrs.version}"
    licenseDir="$out/share/licenses/${finalAttrs.pname}/OpenMonoNerd"
    install -Dm644 -t "$licenseDir" "$nerdDir/NERD-FONTS.md"
    cp -r "$nerdDir/licenses" "$licenseDir/"

    runHook postInstall
  '';

  meta = {
    description = "OpenMono, OpenMono Nerd, and OpenMono Kinky desktop fonts";
    homepage = "https://openmono.com/";
    # The Nerd variant carries additional licenses for its icon sets.
    license = with lib.licenses; [
      ofl
      asl20
      bitstreamVera
      cc-by-40
      mit
      unlicense
    ];
    platforms = lib.platforms.all;
  };
})
