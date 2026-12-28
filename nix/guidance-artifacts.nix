{
  pkgs,
  self,
  extraInstructions ? "",
}:
let
  inherit (pkgs) lib;
  skillEntries = builtins.readDir "${self}/skills";
  skillNames = builtins.sort builtins.lessThan (
    builtins.filter (
      name:
      skillEntries.${name} == "directory"
      && builtins.pathExists "${self}/skills/${name}/SKILL.md"
    ) (builtins.attrNames skillEntries)
  );
  sharedGuidance = lib.trim (builtins.readFile "${self}/setup/templates/APPEND_SYSTEM.md");
  localGuidance = lib.trim extraInstructions;
  rootGuidance = lib.trim (builtins.readFile "${self}/setup/templates/APPEND_SYSTEM_ROOT.md");
  guidanceText = ''
    ${sharedGuidance}${lib.optionalString (localGuidance != "") "\n\n${localGuidance}"}

    <root_guidance>
    ${rootGuidance}
    </root_guidance>
  '';
  agentGuidance = pkgs.writeText "pi-env-agent-guidance.md" guidanceText;
  agyPlugin = pkgs.runCommandLocal "pi-env-agy-plugin" { } ''
    mkdir -p "$out/rules" "$out/skills"
    printf '{"name":"pi-env"}\n' > "$out/plugin.json"
    cp ${agentGuidance} "$out/rules/AGENTS.md"
    ${lib.concatMapStringsSep "\n" (name: ''
      ln -s ${self}/skills/${name} "$out/skills/${name}"
    '') skillNames}
  '';
in
{
  inherit agentGuidance agyPlugin skillNames;
}
