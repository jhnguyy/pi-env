# pi-env prerequisites

Nix-backed setups can supply the workbench through the [runtime integration](setup.md#runtime-integration). Without Nix, portable setup requires Git and Nub; Nub selects the Node runtime from `package.json#engines.node`.

Setup performs one frozen dependency installation, followed by [hydration](../scripts/hydrate.mjs). It does not delete dependencies or retry a failed installation.

Local Nix needs flakes and a usable store. Externally managed setup consumes supplied tools without invoking Nix. Neither path changes system packages or remote-builder configuration through portable setup.

Personal defaults and explicit reset behavior are described in [setup](setup.md). Resource enablement belongs to Pi's stock package manager.

## Local Nix on macOS: high Finder CPU

If Finder’s CPU usage stays high during a local Nix build or garbage collection, check whether Finder has displayed a directory with a symlink into `/nix/store`, such as a `result` link. [Sandydoo’s investigation](https://sandydoo.me/writing/2026-12-finder-on-macos-is-slowing-down-your-nix-builds/) found that store changes can keep Finder busy even after the window closes.

If you reproduce the slowdown and `/nix` is a dedicated Nix volume, consider the article’s opt-in workaround. The undocumented `/nix/.fseventsd/ignore` marker suppresses FSEvents for the entire volume, so tools that depend on those events will no longer see changes there. pi-env setup does not change these markers.

Before following the article’s steps, record whether `/nix/.fseventsd/no_log` is present: `no_log` takes precedence over `ignore`. After rebooting, repeat the same workload and compare Finder CPU. To roll back, remove the `ignore` marker you added, restore `no_log` if you removed it, and reboot again.

## Recommended tools

Setup [reports](../setup/environment.sh) missing recommended tools, including Ghostty on GUI hosts, but does not install them. The [Ghostty config](../ghostty/config) selects its font. See [themes](themes.md#terminals) for terminal installation.

## tmux window naming

Interactive Pi sessions inside tmux can label their windows through
[session-manager](session-manager.md). Naming does not require a coordinator or a
workspace manifest.

## Dev-tools runtime

Portable dev-tools setups require `flock` on `PATH`; Nix and container setups include it.

Set `PI_ENV_LSP_DIR` to an existing absolute runtime directory to isolate a daemon
from other checkouts or deployments. Leave it unset to share the default daemon
for your user in `/tmp`.
