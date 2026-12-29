# Atuin

Atuin is opt-in and host-owned. Setup does not install or detect it.

Before enabling it, review [capture exclusions](https://docs.atuin.sh/guide/excluding-commands/):
redaction is best-effort, local searchable state is not encrypted, and MCP results
can reach the model provider. Capture may include other supported agents under
the same user. History and thread text sync encrypted; terminal output stays local. Tool payloads are bounded around 64 KiB and may be clipped or
omitted, including media: capture is context, not lossless archival. Continuing
an existing session can capture its prior conversation.

## Home Manager

Each toggle is off by default and widens what Atuin records or shares:

| Option                        | Adds                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `pi-env.atuin.enable`         | The [pinned client](../nix/atuin.nix), local shell history, and the Pi command hook, which records bash commands Pi runs |
| `pi-env.atuin.sync.enable`    | Automatic encrypted sync to the configured server                                                                        |
| `pi-env.atuin.capture.enable` | Terminal output capture through the PTY proxy, and agent thread capture                                                  |
| `pi-env.atuin.mcp.enable`     | An `atuin` MCP server for Pi with its [guidance](../nix/atuin-guidance.md)                                               |

The toggles set `programs.atuin.settings` as defaults, so host values override
them. They are configuration, not enforcement: block the sync endpoint on the
network when sync must not happen. When upgrading from Atuin 18.24, rename any
host override of `programs.atuin.settings.threads.capture` to `threads.enabled`.

```nix
{
  pi-env.atuin = {
    enable = true;
    mcp.enable = true;
  };
  programs.atuin.settings.sync_address = "https://history.example.net";
}
```

Hosts own the sync endpoint, writable state, credentials and shell integration
choices. Keep work and homelab services, credentials and state separate. Never
put secrets or mutable data in the Nix store. Change managed TOML through Nix,
not `atuin config set`.

Disabling the option removes the integration but not data already captured under
`ATUIN_HOME`.

The module assumes Pi's default agent directory. If using Home Manager's daemon
service instead of autostart, disable `settings.daemon.autostart` and pass the
same `ATUIN_*` environment to that service.

### Pi Roam workers

To expose an existing local history on the machine where a session works, set `pi-env.roam.mcp.atuin.enable = true;` alongside `programs.atuin.enable = true;`. This runs the configured `atuin mcp` over stdio. It does not require either Pi runtime, start a second daemon service, or change Atuin's sync or capture policy. The separate `pi-env.atuin.mcp.enable` option is for the Pi CLI.

The [worker module](../nix/roam-mcp.nix) owns `~/.config/pi/mcp.json` when any server is configured. Declare other local commands under `pi-env.roam.mcp.servers.<name>` (`command`, `args`, `env`) instead of also managing that file. Use unique names and keep secrets out of these values. Sessions with access to the machine file may query history, output and threads, including previously synced data.

## Without Home Manager

After [installing Atuin](https://docs.atuin.sh/guide/installation/), install only
Pi's command history hook:

```sh
atuin setup --only --agent-history --agents pi --no-import
```

Restart Pi or run `/reload`. The hook embeds the path to the Atuin executable
used to install it; rerun setup if that path changes. To opt into MCP separately,
see [Pi's MCP documentation](https://pi.dev/docs/mcp) and register `atuin mcp`.
