import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";

import { isStatusState, statusDefinitions, type StatusState } from "./state";

const colorPattern =
  /^(?:#[0-9a-fA-F]{6}|colour(?:[0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-5]))$/;
const ownerOption = "@pi_agent_owner";
const paneOption = "@pi_agent_pane_status";
const windowOption = "@pi_agent_status";
const rankOption = "@pi_agent_rank";

interface PaneStatus {
  pane: string;
  window: string;
  owner: string;
  value: string;
  state: StatusState;
  /** The state string as stored; acknowledgement must not rewrite another version's vocabulary. */
  stored: string;
  seen: boolean;
  color: string;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parsePane(line: string): PaneStatus | undefined {
  const [pane, window, owner, state, seen, color, frame] = line.split("|");
  if (
    !/^%\d+$/.test(pane) ||
    !/^@\d+$/.test(window) ||
    !/^[1-9]\d*-[0-9a-f-]{36}$/.test(owner) ||
    // Accept the legacy `running` spelling of `working` from older peers.
    !isStatusState(state === "running" ? "working" : state) ||
    (seen !== "0" && seen !== "1") ||
    !colorPattern.test(color) ||
    // Accept legacy frame digits; current writers emit 0.
    !/^[0-9]$/.test(frame)
  )
    return undefined;
  return {
    pane,
    window,
    owner,
    value: [state, seen, color, frame].join("|"),
    state: state === "running" ? "working" : (state as StatusState),
    stored: state,
    seen: seen === "1",
    color,
  };
}

// These strings are parsed by tmux, never by a shell. Every interpolated field
// comes from a validated ID, token, palette, or our own fixed vocabulary.
function equal(option: string, value: string): string {
  return `#{==:#{${option}},${value}}`;
}

function guarded(pane: PaneStatus, command: string): string[] {
  return [
    "if-shell",
    "-F",
    "-t",
    pane.pane,
    `#{&&:${equal(ownerOption, pane.owner)},${equal(paneOption, pane.value)}}`,
    command,
  ];
}

function batch(commands: string[][]): string[] {
  return commands.flatMap((command, index) => (index ? [";", ...command] : command));
}

interface WindowRows {
  rows: string[];
  indicator: string;
  rank: string;
}

function windowRows(lines: string[]): Map<string, WindowRows> {
  const windows = new Map<string, WindowRows>();
  const visited = new Set<string>();
  for (const line of lines) {
    const [row, indicator, rank] = line.split("\t");
    const [pane, window] = row.split("|");
    if (!/^%\d+$/.test(pane) || !/^@\d+$/.test(window) || visited.has(pane)) continue;
    // Linked windows appear once per session in list-panes -a.
    visited.add(pane);
    const current = windows.get(window) ?? { rows: [], indicator, rank };
    current.rows.push(row);
    windows.set(window, current);
  }
  return windows;
}

interface WindowSnapshot {
  panes: PaneStatus[];
  values: string[];
  commands: string[][];
}

function acknowledge(rows: string[], viewed: boolean): WindowSnapshot {
  const snapshot: WindowSnapshot = { panes: [], values: [], commands: [] };
  for (const line of rows) {
    const [id, , token, ...fields] = line.split("|");
    let value = `${id}|${token}|${fields.join("|")}~`;
    const pane = parsePane(line);
    if (pane) {
      const pid = Number(pane.owner.split("-")[0]);
      if (!Number.isSafeInteger(pid) || !alive(pid)) {
        snapshot.commands.push(
          guarded(
            pane,
            `set-option -p -u -t ${pane.pane} ${ownerOption} ; set-option -p -u -t ${pane.pane} ${paneOption}`,
          ),
        );
        value = `${pane.pane}||~`;
      } else {
        if (viewed && !pane.seen) {
          const acknowledged = `${pane.stored}|1|${pane.color}|0`;
          snapshot.commands.push(
            guarded(pane, `set-option -p -t ${pane.pane} ${paneOption} '${acknowledged}'`),
          );
          pane.seen = true;
          value = `${pane.pane}|${pane.owner}|${acknowledged}~`;
        }
        snapshot.panes.push(pane);
      }
    }
    snapshot.values.push(value);
  }
  return snapshot;
}

function windowCommand(
  window: string,
  current: WindowRows,
  snapshot: WindowSnapshot,
): string[] | undefined {
  snapshot.panes.sort(
    (a, b) =>
      statusDefinitions[b.state].priority - statusDefinitions[a.state].priority ||
      Number(a.pane.slice(1)) - Number(b.pane.slice(1)),
  );
  const winner = snapshot.panes[0];
  // The tab format resets the style after the indicator; seen states keep the tab's weight.
  const indicator = winner
    ? `#[fg=${winner.color},nodim${winner.seen ? "" : ",bold"}]${statusDefinitions[winner.state].glyph}`
    : "";
  // Priority digit then colour, so tmux formats can rank windows without parsing styles.
  const rank = winner ? `${statusDefinitions[winner.state].priority}${winner.color}` : "";
  // A peer may change the window before our pane writes take effect.
  if (!snapshot.commands.length && indicator === current.indicator && rank === current.rank)
    return undefined;
  // P: iterates pane IDs, whereas list-panes follows layout indices.
  const expected = snapshot.values
    .sort((a, b) => Number.parseInt(a.slice(1), 10) - Number.parseInt(b.slice(1), 10))
    .join("");
  // Reject a stale aggregate if another poll changed membership or metadata.
  // Do not interpolate malformed/foreign option values into tmux formats.
  if (!/^[a-zA-Z0-9|#%~\-]*$/.test(expected)) return undefined;
  return [
    "if-shell",
    "-F",
    "-t",
    window,
    `#{==:#{P:#{pane_id}|#{${ownerOption}}|#{${paneOption}}~},${expected}}`,
    winner
      ? `set-option -w -t ${window} ${windowOption} '${indicator}' ; set-option -w -t ${window} ${rankOption} '${rank}'`
      : `set-option -w -u -t ${window} ${windowOption} ; set-option -w -u -t ${window} ${rankOption}`,
  ];
}

/** Best-effort transport. The caller owns polling; close drains pending work. */
export class TmuxStatus {
  private readonly owner = `${process.pid}-${randomUUID()}`;
  private readonly args: string[];
  private readonly valid: boolean;
  private claimed = false;
  private closed = false;
  private state: StatusState | undefined;
  private revision: number | undefined;
  private pending: Promise<void> = Promise.resolve();

  constructor(
    private readonly pane: string,
    socketPath?: string,
  ) {
    this.valid = /^%\d+$/.test(pane);
    this.args = socketPath ? ["-S", socketPath] : [];
  }

  private run(args: string[]): Promise<string | undefined> {
    return new Promise((resolve) => {
      // execFile waits for close after SIGKILL, so a timed-out child cannot
      // accumulate behind subsequent polls. Output is bounded as well.
      execFile(
        "tmux",
        // Without UTF-8 output tmux replaces snapshot tabs and indicator glyphs with '_'.
        ["-u", ...this.args, ...args],
        {
          timeout: 1_000,
          killSignal: "SIGKILL",
          maxBuffer: 1024 * 1024,
          encoding: "utf8",
        },
        (error, stdout) => resolve(error ? undefined : stdout),
      );
    });
  }

  /** Resolves true when this pane's published state is acknowledged (or nothing can be published). */
  update(state: StatusState, color: string, revision?: number): Promise<boolean> {
    if (this.closed || !this.valid || !isStatusState(state) || !colorPattern.test(color))
      return Promise.resolve(true);
    let acknowledged = false;
    this.pending = this.pending.then(async () => {
      // A coalesced working -> done cycle must rearm attention even if the
      // previous published state was also done.
      const unchanged = state === this.state && revision === this.revision;
      // Read acknowledgement at the write boundary: another pane's poll may
      // have marked this pane viewed since our previous update.
      const seen = unchanged ? `#{?#{m:${state}|1|*,#{${paneOption}}},1,0}` : "0";
      const desired = `${state}|${seen}|${color}|0`;
      const claiming = !this.claimed;
      if (!claiming) {
        const publish = [
          "if-shell",
          "-F",
          "-t",
          this.pane,
          `#{&&:${equal(ownerOption, this.owner)},#{!=:#{${paneOption}},${desired}}}`,
          `set-option -p -F -t ${this.pane} ${paneOption} '${desired}'`,
        ];
        const result = await this.aggregate([publish]);
        if (result === undefined) return;
        acknowledged = result;
      } else {
        // Confirm the claim separately: a failed snapshot must not trigger a new claim.
        const claim = batch([
          ["set-option", "-p", "-t", this.pane, ownerOption, this.owner],
          ["set-option", "-p", "-t", this.pane, paneOption, `${state}|0|${color}|0`],
        ]);
        if ((await this.run(claim)) === undefined) return;
        this.claimed = true;
      }
      this.state = state;
      this.revision = revision;
      if (claiming) acknowledged = (await this.aggregate()) ?? false;
    });
    return this.pending.then(() => acknowledged);
  }

  /** Undefined when the snapshot failed; otherwise whether this pane is acknowledged. */
  private async aggregate(publish: string[][] = []): Promise<boolean | undefined> {
    const output = await this.run(
      batch([
        ...publish,
        [
          "list-panes",
          "-a",
          "-F",
          `#{pane_id}|#{window_id}|#{${ownerOption}}|#{${paneOption}}\t#{${windowOption}}\t#{${rankOption}}`,
        ],
        ["list-clients", "-F", "#{window_id}"],
      ]),
    );
    if (output === undefined) return undefined;
    // Client rows are window IDs (@n); pane rows start with %n.
    const lines = output.split("\n");
    const viewed = new Set(lines.filter((line) => /^@\d+$/.test(line)));
    const commands: string[][] = [];
    let acknowledged = false;
    for (const [window, current] of windowRows(lines)) {
      const snapshot = acknowledge(current.rows, viewed.has(window));
      const own = snapshot.panes.find((pane) => pane.owner === this.owner);
      if (own) acknowledged = own.seen;
      commands.push(...snapshot.commands);
      const command = windowCommand(window, current, snapshot);
      if (command) commands.push(command);
    }
    // The acknowledgement write is part of this batch; keep polling if it failed.
    if (commands.length && (await this.run(batch(commands))) === undefined) return false;
    return acknowledged;
  }

  close(): Promise<void> {
    if (this.closed) return this.pending;
    this.closed = true;
    if (!this.valid) return this.pending;
    this.pending = this.pending.then(async () => {
      if (!this.claimed) return;
      await this.run([
        "if-shell",
        "-F",
        "-t",
        this.pane,
        equal(ownerOption, this.owner),
        `set-option -p -u -t ${this.pane} ${ownerOption} ; set-option -p -u -t ${this.pane} ${paneOption}`,
      ]);
      await this.aggregate();
    });
    return this.pending;
  }
}
