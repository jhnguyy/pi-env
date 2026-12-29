# Setup reference

For installation modes and commands, start with [README](../README.md#setup-choices). Normal setup registers pi-env and preserves personal settings except the managed stall-timeout and retry keys, which every run reapplies so hung provider requests fail fast into Pi's retry. Use project settings to override those keys.

[Managed settings](../setup/managed-settings-core.mjs) owns the initial baseline and managed keys; use `pi config` to select package resources.

Package resource selections name paths inside pi-env. Setup moves pi-env's selections in your user settings from `.pi/extensions/` or `extensions/` to `src/extensions/`, and from `.agents/skills/` to `skills/`. Update any project settings that select pi-env resources by those older paths yourself.

For optional shell/session capture, see [Atuin](atuin.md).

## Explicit reset

Run `./setup.sh --reset` to back up existing settings and restore the baseline with only pi-env registered. Reset replaces only `settings.json`; other agent-directory files and project settings remain. Reinstall local adapters afterward; adapter setup must not reset the base implicitly.

See [settings registration and rollback](../setup/apply-managed-settings.mjs) for backup and failure handling.

## System instructions

After updating guidance, rerun setup, then start a new Pi session or use `/reload`. A trusted project `.pi/SYSTEM.md` or `.pi/APPEND_SYSTEM.md` overrides the matching agent-directory file.

`SYSTEM.md` replaces Pi's default core prompt, including its tool list, tool rules, and docs index. Keep shared guidance in `APPEND_SYSTEM.md`. The general extension strips setup's managed-block markers from prompts and context files, expands `{{tools}}` from Pi's `toolSnippets`, `toolGuidelines`, and `promptGuidelines` for active non-hidden tools, and adds the agent-directory `APPEND_SYSTEM_ROOT.md` to top-level sessions only; delegated subagents don't load it.

See the [core prompt](../setup/templates/SYSTEM.md), [shared system instructions](../setup/templates/APPEND_SYSTEM.md), [root communication guidance](../setup/templates/APPEND_SYSTEM_ROOT.md), [guidance installation](../setup/pi-config.mjs), and [managed-block preservation rules](../setup/managed-block.mjs).

To apply the same guidance and skills globally in Claude Code, Antigravity CLI (`agy`), or Pi Roam, enable `pi-env.guidance.{claude,agy,roam}.enable` through [the Home Manager guidance module](../nix/guidance.nix). Set `pi-env.guidance.extraInstructions` to add local policy to those targets without changing the shared templates. This text enters the Nix store; never include secrets.

## Pi Roam with Home Manager

Import `pi-env.homeManagerModules.default` in your Home Manager configuration. Choose the capabilities you need independently of `pi-env.enable`:

- `pi-env.roam.enable = true;` installs `pi-roam` on Linux (x86-64 or ARM64) and Apple Silicon macOS. It does not install the Mac app, start a service, sign in or enroll a machine. Set `pi-env.roam.package` to use a host package providing `bin/pi-roam` instead of the pinned [standalone release](../nix/pi-roam.nix).
- `pi-env.roam.gruvbox.enable = true;` links the [Gruvbox plugin](../src/roam/gruvbox/) for all named servers under this user. Restart Roam to discover it. `--dir` instances skip shared plugins. To build just the plugin directory, run `nix build .#roam-gruvbox`.
- `pi-env.guidance.roam.enable = true;` links `~/.config/pi/AGENTS.md` and the individual skills under `~/.config/pi/skills/` on the worker. If the server already supplies the same instructions, enable only one copy in Roam's AGENTS.md settings.

Before activation, run `nix run .#verify-roam` from this checkout on the target machine. It checks a sample Home Manager configuration with synthetic history and notes, then starts and stops Roam on loopback in a temporary home before, during and after linking Gruvbox. It does not switch your profile or sign in.

After activation, run `pi-roam paths` to inspect the server directories without starting Roam. On Linux, server configuration follows `XDG_CONFIG_HOME`, but the worker still reads guidance under `~/.config/pi/`.

### Read-only Obsidian vault

Set `pi-env.roam.mcp.obsidian.vault = "${config.home.homeDirectory}/Documents/My Vault";` on the worker. Use an absolute **string**, not a Nix path literal. Home Manager records the path in `~/.config/pi/mcp.json`, not the vault contents. Omit the option to leave it off. This works without installing a Roam server on the worker and shares the [machine file with Atuin](atuin.md#pi-roam-workers).

Roam runs the local [Notes adapter](../src/roam/notes/server.ts) over stdio. It offers `list`, `read` and `search` for visible Markdown files, with no write tools, network fallback or CLI provider registration. The machine file applies to sessions on that worker. Local reads can still reach a hosted model, and this adapter does not restrict files other tools can access.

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
