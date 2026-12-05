# 1Password CLI authorization

With the 1Password app integration, `op` ties each approval to the terminal that asked for it. Pi's bash tool starts every command detached from Pi's terminal, so without help each `op` call from bash, codemode, a subagent, or a `!` command asks for Touch ID again.

The `general` extension routes those calls through Pi's own process. When Pi starts in a terminal with `op` on `PATH`, the extension puts an `op` shim ahead of the real one for Pi's child processes. A shim call with no controlling terminal goes to a broker in Pi, which runs the real `op` in Pi's terminal. One approval then covers every agent command in that Pi process for as long as 1Password keeps it: until 10 minutes of inactivity, and at most 12 hours. Calls run one at a time, so parallel commands wait for a single approval.

The broker runs only these read-only commands: `read`, `inject`, `whoami`, `item get`, `item list`, `vault get`, `vault list`, and `document get`. The subcommand must be the first argument, so put global flags such as `--account` after it. Other commands, including `op run`, bypass the broker and ask for approval as before.

While an approval is active, any command the agent runs can read any item your account can read without a new prompt. To keep a Touch ID check on each read, set `"general": { "onePasswordBroker": false }` in `~/.pi/agent/settings.json` and restart Pi. The broker's socket sits in a private temporary directory and requires a per-process token that only Pi's child processes receive. Other processes running as your user can read that token from Pi's child processes, so the token does not protect against them.
