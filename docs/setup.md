# Setup reference

For installation modes and commands, start with [README](../README.md#setup-choices). Normal setup registers pi-env and preserves personal settings except the managed stall-timeout and retry keys, which every run reapplies so hung provider requests fail fast into Pi's retry. Use project settings to override those keys.

[Managed settings](../setup/managed-settings-core.mjs) owns the initial baseline and managed keys; use `pi config` to select package resources.

Package resource selections name paths inside pi-env. Setup moves pi-env's selections in your user settings from `.pi/extensions/` or `extensions/` to `src/extensions/`, and from `.agents/skills/` to `skills/`. Update any project settings that select pi-env resources by those older paths yourself.

For optional shell/session capture, see [Atuin](atuin.md).

## Explicit reset

Run `./setup.sh --reset` to back up existing settings and restore the baseline with only pi-env registered. Reset replaces only `settings.json`; other agent-directory files and project settings remain. Reinstall local adapters afterward; adapter setup must not reset the base implicitly.

See [settings registration and rollback](../setup/apply-managed-settings.mjs) for backup and failure handling.

## System instructions

On first install, setup leaves prompts alone and registers pi-env with skills off. Ordinary reruns keep your choices. Run `./setup.sh --guidance` to install or refresh prompts and enable skills. It preserves nonempty skill filters. Start a new Pi session or use `/reload`.

A trusted project `.pi/SYSTEM.md` or `.pi/APPEND_SYSTEM.md` overrides the matching agent-directory file.

`SYSTEM.md` replaces Pi's default core prompt, including its tool list, tool rules, and docs index. Keep shared guidance in `APPEND_SYSTEM.md`. The general extension strips setup's managed-block markers from prompts and context files, expands `{{tools}}` from Pi's `toolSnippets`, `toolGuidelines`, and `promptGuidelines` for active non-hidden tools, and adds the agent-directory `APPEND_SYSTEM_ROOT.md` to top-level sessions only; delegated subagents don't load it.

See the [core prompt](../setup/templates/SYSTEM.md), [shared system instructions](../setup/templates/APPEND_SYSTEM.md), [root communication guidance](../setup/templates/APPEND_SYSTEM_ROOT.md), [guidance installation](../setup/pi-config.mjs), and [managed-block preservation rules](../setup/managed-block.mjs).

To apply the same guidance and skills globally in Claude Code, Antigravity CLI (`agy`), standalone Pi CLI, or Pi Roam, enable `pi-env.guidance.{claude,agy,pi,roam}.enable` through [the Home Manager guidance module](../nix/guidance.nix). Use `pi-env.guidance.extraInstructions` for local policy and `pi-env.guidance.extraSkills.<name>` for a directory containing `SKILL.md`. Both enter the Nix store; keep secrets out.

For Pi CLI, choose one owner. Use `pi-env.guidance.pi.enable` with the default `~/.pi/agent` directory and stock Pi to pin instructions and skills without registering the checkout. If setup manages your prompts and skills, leave this option off so Pi loads them once.

## Pi Roam with Home Manager

Import `pi-env.homeManagerModules.default`. Neither the [server](../nix/roam.nix) nor the [worker tools](../nix/roam-mcp.nix) require `pi-env.enable`.

- **Server:** `pi-env.roam.enable` installs the standalone CLI on Linux (x86-64 or ARM64) and Apple Silicon macOS, not the Mac app or a service. Override `pi-env.roam.package` to supply your own `pi-roam`.
- **Appearance:** `pi-env.roam.gruvbox.enable` shares [Gruvbox](../src/roam/gruvbox/) across named servers after restart. Instances using `--dir` skip shared plugins.
- **Worker:** Set `pi-env.roam.mcp.obsidian.vault` to an absolute path string for read-only Notes, or enable [Atuin](atuin.md#pi-roam-workers). Local tool results can reach a hosted model. If you enable [shared guidance](#system-instructions), select only one copy of the instructions in Roam.

Declare additional stdio servers under `pi-env.roam.mcp.servers` instead of writing `~/.config/pi/mcp.json` separately. The configuration enters the Nix store; keep secrets out.

Run `nix run .#verify-roam` to test startup and Home Manager file activation and rollback in a temporary home, without switching your profile. After activation, `pi-roam paths` shows server directories. Linux servers follow `XDG_CONFIG_HOME`; worker files stay under `~/.config/pi/`.

If your host already provides Roam, pass its executable to `nix run .#verify-roam -- "$(command -v pi-roam)"`. The check turns Gruvbox off, restarts Roam and turns it back on in the temporary home. Hosts that manage their own service can use `packages.<system>.pi-roam` and `packages.<system>.roam-gruvbox` directly.

## Runtime integration

`PI_CODING_AGENT_DIR` selects user state; `PI_AGENT_DIR` is a legacy alias. Conflicting selections are rejected. See [directory resolution](../setup/agent-dir.sh).

The [runtime adapter](../setup/runtime.mjs) provides portable CLI installation and session launching. [Hydration](../scripts/hydrate.mjs) prepares dependency-install artifacts. In Nix-backed setups, the [package outputs](../nix/outputs.nix) distinguish a tools-only environment from a toolchain that also supplies Pi. Keeping those outputs separate lets infrastructure provision tools without taking ownership of the application's revision.

### Declarative host integration

The exported [Home Manager module](../nix/home-manager.nix) can provision Pi and terminal integration from a locked flake input. When it does, editing a working checkout does not replace those activated artifacts. Update the consuming input and activate its generation when those are the intended changes. Builder access, binary-cache trust, and host activation belong to that consuming infrastructure, not portable setup; use isolated state rather than a live profile to validate setup changes.

For a declaratively managed launcher, set the module's `pi-env.checkoutPath` option. Other Nix consumers can use the [shared launcher export](../nix/outputs.nix) and its [runtime bindings](../nix/pi-launcher.nix); [setup policy](../setup/policy.mjs) owns setup integration.

With `pi-env.homeManager.sync.enable`, setup reports when the consuming flake's pi-env input differs from `main`. Setup also runs from the post-merge hook, so it updates the input and switches generations only when you pass `--sync-home-manager`. See [Home Manager sync](../setup/home-manager.mjs) for the conditions it checks.

### Externally managed tools with checkout-owned Pi

An external provisioner can supply Node, Nub, and command-line tools through `packages.<system>.tools`. Pi then comes from the checkout's Nub-installed dependencies, not the Nix Pi package.

For a container that exposes Node at the stable path `/bin/node`, run setup from the writable checkout:

```bash
unset PI_PACKAGE_DIR PI_ENV_PI_EXECUTABLE PI_ENV_CLI_MANAGED_BY_NIX
export PI_ENV_NODE_BIN=/bin/node
export NODE_EXECUTABLE=/bin/node
./setup.sh --nix-managed
```

The provisioner must make `/bin/node` executable and put Nub and the other tools on `PATH`. For another layout, use its stable Node path for both variables. Setup records that path in the Pi wrapper. Do not supply a generation-specific Nix store path for this mode.

Leave `PI_PACKAGE_DIR` and `PI_ENV_PI_EXECUTABLE` unset during setup and subsequent sessions. Do not enable `PI_ENV_CLI_MANAGED_BY_NIX`: setup must write the user-local Pi wrapper. The provisioner must put `${PI_BIN_DIR:-$HOME/.local/bin}` before other Pi executables on `PATH`. `--nix-managed` leaves shell profiles and terminal configuration to the provisioner. See [runtime integration](#runtime-integration) for setup implementation owners.

After updating the application checkout, rerun the same setup command. Reuse the tools package while it satisfies the checkout's [runtime requirements](../package.json). The consumer owns source revision selection, persistent state, setup sequencing, and session restarts. Existing sessions do not reload the updated runtime automatically.
