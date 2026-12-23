# 1Password CLI approvals

When Pi runs in a terminal, the `general` extension lets agent `op` calls reuse the approval given to Pi's terminal. Pi runs bash, codemode, subagent, and `!` commands without a terminal, so each `op` call would otherwise ask for approval again. Pi's child processes get an `op` shim on `PATH` that runs the real `op` in Pi's process.

These calls run the real `op` directly, and ask for their own approval when they need one:

- calls with a `/dev/fd/…` argument, such as `--env-file=<(…)`
- calls other than `op inject` with piped or redirected input
- calls with `OP_SERVICE_ACCOUNT_TOKEN` or an `OP_SESSION_…` variable set

To turn this off, set `"general": { "onePasswordBroker": false }` in `~/.pi/agent/settings.json` and restart Pi. A project's settings can also turn it off, but cannot turn it back on.
