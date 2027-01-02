{
  pkgs,
  extraInstructions ? "",
  extraSkills ? { },
}:
let
  inherit (pkgs) lib;
  # Keep sibling skills together for relative links between their documents.
  skills = ../skills;
  skillEntries = builtins.readDir skills;
  bundled = builtins.filter (
    name: skillEntries.${name} == "directory" && builtins.pathExists (skills + "/${name}/SKILL.md")
  ) (builtins.attrNames skillEntries);
  skillNames = bundled ++ builtins.attrNames extraSkills;
  skillSource = name: extraSkills.${name} or "${skills}/${name}";
  sharedGuidance = lib.trim (builtins.readFile ../setup/templates/APPEND_SYSTEM.md);
  localGuidance = lib.trim extraInstructions;
  rootGuidance = lib.trim (builtins.readFile ../setup/templates/APPEND_SYSTEM_ROOT.md);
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
    # Antigravity lists skills only when their directories are real, even though validation follows links.
    ${lib.concatMapStringsSep "\n" (name: ''
      cp -R ${skillSource name} "$out/skills/${name}"
    '') skillNames}
  '';
in
assert lib.assertMsg (lib.all (
  name:
  builtins.match "[a-z0-9][a-z0-9-]*" name != null
  && !(builtins.elem name bundled)
  && builtins.pathExists (extraSkills.${name} + "/SKILL.md")
) (builtins.attrNames extraSkills)) "Extra skills need distinct lowercase names and a SKILL.md";
{
  inherit
    agentGuidance
    agyPlugin
    skillNames
    skillSource
    ;
}
