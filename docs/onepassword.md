# 1Password CLI authorization

With the 1Password app integration, `op` ties each approval to the terminal that asked for it. Pi's bash tool starts every command detached from Pi's terminal, so without help each `op` call from bash, codemode, a subagent, or a `!` command asks for Touch ID again.

The `general` extension routes those calls through Pi's own process. When Pi starts in a terminal with `op` on `PATH`, the extension puts an `op` shim ahead of the real one for Pi's child processes. A shim call with no controlling terminal goes to a broker in Pi, which runs the real `op` with the caller's arguments, working directory, and environment in Pi's terminal, and streams its output and exit status back; a signal death reports 128 plus the signal number, as a shell does. Only `op inject` receives the caller's input, so a loop that reads its own input can still call `op read`. One approval then covers every agent `op` call in that Pi process for as long as 1Password keeps it: until 10 minutes of inactivity, and at most 12 hours.

`op run` works the same way, so its command runs under `op` in Pi's process tree. Stopping the calling command, or exiting Pi, sends `op` SIGTERM; whether the command `op run` started stops too depends on `op` passing that signal on.

Some calls run the real `op` directly:

- Calls that pass a `/dev/fd/…` path, such as `--env-file=<(…)`, because that path exists only in the calling shell. These ask for approval.
- Calls with `OP_SERVICE_ACCOUNT_TOKEN` or an `OP_SESSION_…` variable set, because `op` authenticates those without the app.

To turn the broker off, set `"general": { "onePasswordBroker": false }` in `~/.pi/agent/settings.json` and restart Pi.
