{ light, dark }:
let
  color = name: "light-dark(${light.${name}}, ${dark.${name}})";
in
''
  @media (forced-colors: none) {
    :root {
      --toolbox-background-image: none !important;
      --toolbox-background-color: ${color "bg1"} !important;
      --toolbox-background-color-inactive: ${color "bg1"} !important;
      --toolbox-text-color: ${color "fg1"} !important;
      --toolbox-text-color-inactive: ${color "fg2"} !important;
      --toolbar-background-color: ${color "bg1"} !important;
      --toolbar-text-color: ${color "fg1"} !important;
      --toolbar-field-background-color: ${color "bg0"} !important;
      --toolbar-field-background-color-focus: ${color "bg0"} !important;
      --toolbar-field-text-color: ${color "fg1"} !important;
      --toolbar-field-text-color-focus: ${color "fg1"} !important;
      --toolbar-field-border-color-focus: ${color "orange"} !important;
      --tab-background-color-selected: ${color "orange"} !important;
      --tab-text-color-selected: ${color "bg0"} !important;
    }

    panel, menupopup {
      --panel-background-color: ${color "bg2"} !important;
      --panel-text-color: ${color "fg1"} !important;
    }
  }
''
