# Gruvbox themes

## Pi

Setup registers the [Pi themes](../themes/). Fresh setup and explicit reset select the [baseline theme](../setup/managed-settings-core.mjs); ordinary setup preserves personal choices.

Use `/settings` to choose a theme, or `system` to follow terminal colors. After a package update, use `/reload`. If themes are missing, check their availability with `pi config`.

## Terminals

[Terminal setup](../setup/terminal-config.mjs) configures tmux to follow the background each client reports, treating an unknown background as dark. Configure the terminal application separately.

### OpenMono fonts

Import `pi-env.homeManagerModules.default` and set `pi-env.fonts.openmono.enable = true;` in your Home Manager configuration. The option works without `pi-env.enable`. Switch generations, then select **OpenMono Nerd** in your terminal (for example, Rex on macOS). Install the font on the machine that runs the terminal, not on the SSH host. If Stylix already manages fonts, use the flake's `packages.${system}.openmono` as its font package instead of enabling a second installer.

### Chrome roles

Chrome uses a tonal surface hierarchy with container/text pairs rather than accent-colored ordinary text: content on bg0, bars on bg1, raised containers on bg2, and focus as an orange container with bg0 text. The [palettes](../themes/) own the colors, and the [tmux template](../setup/templates/tmux.conf) maps its native color slots to these roles.

When changing chrome, meet [W3C's 4.5:1 normal-text target](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) and [3:1 nontext indicator target](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html). Orange text on bg2 falls short, so use the focus container pair instead. Surface steps are intentionally subtle and are not focus indicators on their own.

### Bash prompt

The optional [prompt fragment](../setup/templates/bash-prompt.sh) owns `PS1` and takes its colors from the terminal palette. Setup does not install it. Source it from your interactive shell configuration, or with Home Manager enable `pi-env.shell.bashPrompt.enable` alongside `programs.bash.enable`. Disable it before choosing another prompt.

### Ghostty migration

Remove `pi-env.ghostty.enable` from Home Manager before switching to this version. If you still use Ghostty, configure it in your host configuration; the flake still exports `lib.themes.gruvbox.ghostty.theme`. If portable setup previously linked your Ghostty config, replace any links to the old checkout config with your own config. Setup does not remove existing files.

## Firefox

Set `programs.firefox.profiles.default.userChrome = pi-env.lib.themes.gruvbox.firefox.userChrome;` in Home Manager. Replace `default` with your profile name. Home Manager enables custom stylesheets for the profile. Select **System theme — auto** in Firefox and restart Firefox once after applying the configuration.

The tabs, toolbar, address bar and popups follow Firefox’s light or dark appearance without another restart. The stylesheet does not style websites or override forced colors.

## Slack reference

Setup does not configure Slack. Import one of these strings as a Slack custom theme. Slack's four colors (navigation, selected items, presence, notifications) map to bg0, orange focus, green, and red:

- Dark: `#282828,#fe8019,#b8bb26,#fb4934`
- Light: `#fbf1c7,#af3a03,#79740e,#9d0006`

Slack chooses text colors itself, so the chrome contrast targets above do not carry over. A custom theme does not follow the OS appearance: switch strings manually, or keep one string with a fixed Slack color mode.
