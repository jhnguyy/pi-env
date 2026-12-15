import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { fauxAssistantMessage, fauxProvider, type FauxResponseStep } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  Theme,
  type AgentSession,
  type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import general from "../../../../extensions/general/index";
import type { StatusState } from "../state";
import { TmuxStatus } from "../tmux";

const execute = promisify(execFile);
const palette: Record<StatusState, string> = {
  idle: "colour8",
  working: "#123456",
  done: "#345678",
  error: "colour196",
};
const glyphs = { idle: "○", done: "✓", error: "✗", working: "⠾" };

// Native Pi drives lifecycle events; only inference and the terminal UI adapter are
// local fixtures. Transport scenarios below drive the public transport directly.
// This does not exercise an actual model service or the interactive terminal renderer.
class TmuxFixture {
  readonly socket: string;
  readonly clients: { child: ChildProcess; closed: Promise<void> }[] = [];
  readonly transports: TmuxStatus[] = [];
  readonly sessions: AgentSession[] = [];
  pane = "";
  window = "";
  constructor(readonly root: string) {
    this.socket = join(root, "tmux.sock");
  }

  async command(...args: string[]): Promise<string> {
    const { stdout } = await execute("tmux", ["-S", this.socket, ...args], {
      timeout: 5_000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, TMUX: "", TMUX_PANE: "" },
    });
    return stdout.trim();
  }

  async start(): Promise<void> {
    const ids = await this.command(
      "-f",
      "/dev/null",
      "new-session",
      "-d",
      "-s",
      "status-test",
      "-P",
      "-F",
      "#{pane_id}|#{window_id}",
      "sleep 300",
    );
    [this.pane, this.window] = ids.split("|") as [string, string];
    await this.command("set-option", "-g", "status", "off");
  }

  transport(pane = this.pane): TmuxStatus {
    const transport = new TmuxStatus(pane, this.socket);
    this.transports.push(transport);
    return transport;
  }

  async paneValue(pane = this.pane): Promise<string> {
    return this.command("display-message", "-p", "-t", pane, "#{@pi_agent_pane_status}");
  }
  async indicator(): Promise<string> {
    return this.command("display-message", "-p", "-t", this.window, "#{@pi_agent_status}");
  }
  async rank(): Promise<string> {
    return this.command("display-message", "-p", "-t", this.window, "#{@pi_agent_rank}");
  }
  async client(session: string): Promise<void> {
    const count = this.clients.length + 1;
    const child = spawn("tmux", ["-S", this.socket, "-C", "attach-session", "-t", session], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, TMUX: "", TMUX_PANE: "" },
    });
    this.clients.push({ child, closed: new Promise((resolve) => child.once("close", resolve)) });
    child.stdout?.resume();
    child.stderr?.resume();
    await expect
      .poll(
        async () => {
          const output = await this.command("list-clients", "-F", "#{client_name}");
          return output.split("\n").filter(Boolean).length;
        },
        { timeout: 7_000 },
      )
      .toBe(count);
  }

  async cleanup(): Promise<unknown[]> {
    const failures: unknown[] = [];
    for (const session of this.sessions) {
      for (const release of [
        () => session.abort(),
        () => session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" }),
        () => session.dispose(),
      ]) {
        try {
          await Promise.resolve(release());
        } catch (error) {
          failures.push(String(error));
        }
      }
    }
    for (const transport of this.transports) {
      try {
        await transport.close();
      } catch (error) {
        failures.push(String(error));
      }
    }
    for (const { child, closed } of this.clients) {
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await closed;
      } catch (error) {
        failures.push(String(error));
      }
    }
    try {
      await this.command("kill-server");
    } catch (error) {
      failures.push(String(error));
    }
    return failures;
  }
}

async function fixture(): Promise<TmuxFixture> {
  const root = await mkdtemp(join(tmpdir(), "pi-tmux-status-"));
  const f = new TmuxFixture(root);
  onTestFinished(async () => {
    try {
      const cleanupFailures = await f.cleanup();
      expect(cleanupFailures, "all fixture cleanup steps complete").toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });
  await f.start();
  return f;
}

function indicator(state: StatusState, seen = false): string {
  const glyph = glyphs[state];
  return `#[fg=${palette[state]},nodim${seen ? "" : ",bold"}]${glyph}`;
}

// Resolve a real Theme, including indexed and RGB colors, without global theme state.
function theme(accent = "#123456"): Theme {
  return new Theme(
    {
      accent,
      success: "#345678",
      error: 196,
      muted: 8,
      text: "#eeeeee",
      thinkingXhigh: "#ffffff",
    } as ConstructorParameters<typeof Theme>[0],
    { selectedBg: "#000000" } as ConstructorParameters<typeof Theme>[1],
    "truecolor",
  );
}

const UNEXPECTED_UI = [
  "addAutocompleteProvider",
  "confirm",
  "custom",
  "editor",
  "getAllThemes",
  "getEditorComponent",
  "getEditorText",
  "getTheme",
  "input",
  "notify",
  "onTerminalInput",
  "pasteToEditor",
  "select",
  "setEditorComponent",
  "setEditorText",
  "setFooter",
  "setHeader",
  "setHiddenThinkingLabel",
  "setStatus",
  "setTheme",
  "setTitle",
  "setToolsExpanded",
  "setWorkingIndicator",
  "setWorkingMessage",
  "setWorkingVisible",
] as const;

async function nativeSession(f: TmuxFixture, mode: "tui" | "print" | "rpc" = "tui", retry = false) {
  vi.stubEnv("TMUX", `${f.socket},0,0`);
  vi.stubEnv("TMUX_PANE", f.pane);
  const provider = fauxProvider({
    provider: `tmux-status-${f.sessions.length}`,
    tokenSize: { min: 4, max: 4 },
  });
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 1024 },
    retry: { enabled: retry, maxRetries: 1, baseDelayMs: 1 },
  });
  const agentDir = join(f.root, `agent-${f.sessions.length}`);
  await mkdir(agentDir);
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "empty-auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  const loader = new DefaultResourceLoader({
    cwd: f.root,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [(pi) => pi.registerProvider(provider.provider), general],
  });
  await loader.reload();
  expect(loader.getExtensions().errors).toEqual([]);
  const { session } = await createAgentSession({
    cwd: f.root,
    agentDir,
    modelRuntime,
    model: provider.getModel(),
    resourceLoader: loader,
    settingsManager,
    sessionManager: SessionManager.inMemory(f.root),
    tools: [],
  });
  f.sessions.push(session);
  let currentTheme = theme();
  const uiCalls: string[] = [];
  // The adapter is the external UI seam, not a substitute ExtensionAPI or event runner.
  const liveTheme = theme();
  Object.defineProperty(liveTheme, "colors", { get: () => currentTheme.colors });
  const reject = (operation: string) => () => {
    uiCalls.push(operation);
    throw new Error(`Unexpected UI operation ${operation}`);
  };
  // Pi copies the context's own properties, so a catch-all Proxy would not see these calls.
  // Typing the copy as ExtensionUIContext keeps this list complete as Pi adds operations.
  const rejected = Object.fromEntries(
    UNEXPECTED_UI.map((operation) => [operation, reject(operation)]),
  ) as Record<(typeof UNEXPECTED_UI)[number], () => never>;
  const ui: ExtensionUIContext = {
    ...rejected,
    theme: liveTheme,
    setWidget() {}, // This status fixture has no transcript to mount.
    getToolsExpanded: () => false,
  };
  const errors: unknown[] = [];
  await session.bindExtensions({
    mode,
    uiContext: ui,
    onError: (error) => {
      errors.push(error);
    },
  });
  return {
    session,
    provider,
    uiCalls,
    errors,
    setTheme: (value: Theme) => {
      currentTheme = value;
    },
  };
}

// A provider-side gate gives the test an observable working boundary without
// timing assumptions. Cancellation resolves through the provider's real signal.
function responseGate(): { step: FauxResponseStep; entered: Promise<void>; release: () => void } {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const step: FauxResponseStep = async (_context, options) => {
    enter();
    await new Promise<void>((resolve) => {
      if (options?.signal?.aborted) return resolve();
      options?.signal?.addEventListener("abort", () => resolve(), { once: true });
      void ready.then(resolve);
    });
    return fauxAssistantMessage("controlled local response");
  };
  return { step, entered, release };
}

describe("tmux status integration (real isolated server)", () => {
  it.each([false, true])(
    "aggregates working > error > done > idle despite layout order (linked=%s)",
    async (linked) => {
      const f = await fixture();
      // Exercise the transport without either of tmux's implicit UTF-8 hints.
      vi.stubEnv("TMUX", undefined);
      vi.stubEnv("LC_ALL", "C");
      if (linked) {
        await f.command("new-session", "-d", "-s", "linked", "sleep 300");
        await f.command("link-window", "-s", f.window, "-t", "linked:1");
      }
      const panes = [f.pane];
      for (let i = 0; i < 3; i++)
        panes.push(
          await f.command(
            "split-window",
            "-d",
            "-t",
            f.window,
            "-P",
            "-F",
            "#{pane_id}",
            "sleep 300",
          ),
        );
      const states: StatusState[] = ["idle", "done", "error", "working"];
      const owners = panes.map((pane) => f.transport(pane));
      for (let i = 0; i < states.length; i++) await owners[i].update(states[i], palette[states[i]]);
      for (let i = states.length - 1; i >= 0; i--) {
        expect(await f.indicator(), `priority winner ${states[i]}`).toBe(indicator(states[i]));
        expect(await f.rank(), "rank is priority then colour").toBe(`${i}${palette[states[i]]}`);
        await owners[i].close();
        expect(await f.paneValue(panes[i]), "closed pane metadata removed").toBe("");
      }
      expect(await f.indicator(), "last owner clears window indicator").toBe("");
      expect(await f.rank(), "last owner clears window rank").toBe("");
    },
  );

  it("aggregates legacy running panes written by an earlier, animated version", async () => {
    const f = await fixture();
    const earlier = await f.command(
      "split-window",
      "-d",
      "-t",
      f.window,
      "-P",
      "-F",
      "#{pane_id}",
      "sleep 300",
    );
    // Earlier versions animated a ten-frame spinner and stored its frame, up to 9.
    await f.command(
      "set-option",
      "-p",
      "-t",
      earlier,
      "@pi_agent_owner",
      `${process.pid}-${randomUUID()}`,
    );
    await f.command(
      "set-option",
      "-p",
      "-t",
      earlier,
      "@pi_agent_pane_status",
      "running|0|#123456|7",
    );
    const transport = f.transport();
    expect(await transport.update("idle", palette.idle), "unviewed idle is unacknowledged").toBe(
      false,
    );
    expect(await f.indicator(), "legacy running counts as working").toBe(indicator("working"));
    expect(await f.rank(), "legacy running keeps working priority").toBe("3#123456");
    await f.client("status-test");
    expect(await transport.update("idle", palette.idle, 1), "viewing acknowledges").toBe(true);
    expect(await f.paneValue(earlier), "acknowledgement keeps the peer's vocabulary").toBe(
      "running|1|#123456|0",
    );
    expect(await f.indicator()).toBe(indicator("working", true));
  });

  it("keeps a replacement owner's metadata safe from stale updates and cleanup", async () => {
    const f = await fixture();
    const old = f.transport();
    await old.update("error", palette.error);
    const replacement = f.transport();
    await replacement.update("done", palette.done);
    const owner = await f.command("display-message", "-p", "-t", f.pane, "#{@pi_agent_owner}");
    await old.update("working", palette.working);
    await old.close();
    expect(await f.paneValue(), "old update/close cannot overwrite replacement").toBe(
      "done|0|#345678|0",
    );
    expect(
      await f.command("display-message", "-p", "-t", f.pane, "#{@pi_agent_owner}"),
      "replacement retains ownership",
    ).toBe(owner);
    await replacement.close();
    await replacement.update("working", palette.working);
    expect(await f.indicator(), "closed owner cannot rearm").toBe("");
  });

  it("acknowledges viewing by any real client without polling or theme rearming unseen", async () => {
    const f = await fixture();
    await f.command("new-session", "-d", "-s", "elsewhere", "sleep 300");
    await f.client("elsewhere");
    const transport = f.transport();
    expect(await transport.update("working", palette.working), "unviewed").toBe(false);
    expect(await f.indicator(), "unviewed window is bold").toBe(indicator("working"));
    await f.client("status-test");
    expect(await transport.update("working", palette.working), "viewed").toBe(true);
    const viewed = await f.paneValue();
    expect(viewed, "second client acknowledges working").toBe("working|1|#123456|0");
    expect(await f.indicator()).toBe(indicator("working", true));
    await f.command("switch-client", "-t", "elsewhere");
    await expect
      .poll(async () => (await f.command("list-clients", "-F", "#{window_id}")).split("\n"), {
        timeout: 7_000,
      })
      .not.toContain(f.window);
    await transport.update("working", "#abcdef");
    expect(await f.paneValue(), "polling and theme changes preserve acknowledgement").toBe(
      "working|1|#abcdef|0",
    );
    expect(await f.indicator()).toBe("#[fg=#abcdef,nodim]⠾");
    await transport.update("done", palette.done);
    expect(await f.indicator(), "new state rearms unseen").toBe(indicator("done"));
  });

  it("preserves a peer's acknowledgement when the initial claim outlives its snapshot", async () => {
    const f = await fixture();
    await f.client("status-test");
    const other = await f.command("new-window", "-d", "-P", "-F", "#{pane_id}", "sleep 300");
    const owner = f.transport();
    const peer = f.transport(other);
    // Let tmux publish the claim, but fail the subsequent snapshot invocation.
    await writeFile(
      join(f.root, "tmux"),
      `#!/bin/sh\nfor arg do [ "$arg" != list-panes ] || exit 1; done\nPATH="$TMUX_TEST_PATH" exec tmux "$@"\n`,
      { mode: 0o755 },
    );
    vi.stubEnv("TMUX_TEST_PATH", process.env.PATH);
    vi.stubEnv("PATH", `${f.root}:${process.env.PATH}`);
    try {
      await owner.update("done", palette.done, 2);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await f.paneValue()).toBe("done|0|#345678|0");
    await peer.update("idle", palette.idle);
    expect(await f.paneValue()).toBe("done|1|#345678|0");
    await f.command("select-window", "-t", other);
    await owner.update("done", palette.done, 2);
    expect(await f.paneValue()).toBe("done|1|#345678|0");
  });

  it("repairs a window changed between the snapshot and pane acknowledgement", async () => {
    const f = await fixture();
    await f.client("status-test");
    const owner = f.transport();
    await owner.update("done", palette.done, 0);
    expect(await f.indicator()).toBe(indicator("done", true));
    // Model another poll publishing the bold indicator after this poll read the window.
    await f.command(
      "set-hook",
      "-g",
      "after-list-clients",
      `set-option -w -t ${f.window} @pi_agent_status '${indicator("done")}'`,
    );
    await owner.update("done", palette.done, 2);
    expect(await f.paneValue()).toBe("done|1|#345678|0");
    expect(await f.indicator()).toBe(indicator("done", true));
  });

  it("rearms unseen completion after coalesced transitions return to the same state", async () => {
    const f = await fixture();
    await f.command("new-session", "-d", "-s", "elsewhere", "sleep 300");
    await f.client("status-test");
    const transport = f.transport();
    await transport.update("done", palette.done, 0);
    expect(await f.indicator(), "previous completion is viewed").toBe(indicator("done", true));
    await f.command("switch-client", "-t", "elsewhere");
    // Session polling can coalesce done -> working -> done into one write.
    // A failed publication must not consume the new revision either.
    vi.stubEnv("PATH", f.root);
    try {
      await transport.update("done", palette.done, 2);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await f.indicator()).toBe(indicator("done", true));
    await transport.update("done", palette.done, 2);
    expect(await f.indicator(), "retried completion is unseen").toBe(indicator("done"));
  });

  it("publishes status through native Pi events and releases status and naming on shutdown", async () => {
    const f = await fixture();
    const n = await nativeSession(f);
    await expect.poll(() => f.paneValue(), { timeout: 7_000 }).toMatch(/^idle\|[01]\|colour8\|0$/);
    await expect.poll(() => f.indicator(), { timeout: 7_000 }).toBe(indicator("idle"));
    expect(await f.command("display-message", "-p", "-t", f.pane, "#{window_name}")).toBe(
      `pi-${n.session.sessionManager.getSessionId().slice(-6)}`,
    );

    const gate = responseGate();
    n.provider.setResponses([gate.step]);
    const run = n.session.prompt("Complete a gated local request.");
    await gate.entered;
    try {
      await expect
        .poll(() => f.paneValue(), { timeout: 7_000 })
        .toMatch(/^working\|[01]\|#123456\|0$/);
      await expect.poll(() => f.indicator(), { timeout: 7_000 }).toBe(indicator("working"));
      n.setTheme(theme("#abcdef"));
      await expect
        .poll(() => f.paneValue(), { timeout: 7_000 })
        .toMatch(/^working\|[01]\|#abcdef\|0$/);
    } finally {
      gate.release();
      await run;
    }
    await expect.poll(() => f.paneValue(), { timeout: 7_000 }).toMatch(/^done\|[01]\|#345678\|0$/);

    n.provider.setResponses([
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "deterministic fixture failure",
      }),
    ]);
    await n.session.prompt("Return a deterministic failure.");
    await expect
      .poll(() => f.paneValue(), { timeout: 7_000 })
      .toMatch(/^error\|[01]\|colour196\|0$/);
    await expect.poll(() => f.indicator(), { timeout: 7_000 }).toBe(indicator("error"));
    n.provider.setResponses([fauxAssistantMessage("recovered")]);
    await n.session.prompt("Recover from that failure.");
    await expect.poll(() => f.paneValue(), { timeout: 7_000 }).toMatch(/^done\|[01]\|#345678\|0$/);

    const cancel = responseGate();
    n.provider.setResponses([cancel.step]);
    const cancelled = n.session.prompt("Wait for cancellation.");
    await cancel.entered;
    try {
      await expect
        .poll(() => f.paneValue(), { timeout: 7_000 })
        .toMatch(/^working\|[01]\|#abcdef\|0$/);
      await n.session.abort();
      await cancelled;
    } finally {
      cancel.release();
    }
    expect(n.session.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "aborted" });
    await expect.poll(() => f.paneValue(), { timeout: 7_000 }).toMatch(/^idle\|[01]\|colour8\|0$/);

    expect(n.uiCalls, "no extension UI modifications").toEqual([]);
    expect(n.errors, "no native extension errors").toEqual([]);
    await n.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    expect(await f.paneValue(), "shutdown drains pane metadata").toBe("");
    expect(await f.indicator(), "shutdown drains window metadata").toBe("");
    expect(await f.command("show-options", "-wv", "-t", f.pane, "automatic-rename")).toBe("on");
  }, 30_000);

  it("drains the replacement publisher when shutdown overlaps session rebind", async () => {
    const f = await fixture();
    const n = await nativeSession(f);
    await expect.poll(() => f.paneValue()).toMatch(/^idle\|/u);
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nativeClose = TmuxStatus.prototype.close;
    let closes = 0;
    const close = vi
      .spyOn(TmuxStatus.prototype, "close")
      .mockImplementation(async function (this: TmuxStatus) {
        if (++closes === 1) {
          enter();
          await released;
        }
        await nativeClose.call(this);
      });
    try {
      const rebind = n.session.bindExtensions({});
      await entered;
      const shutdown = n.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      release();
      await Promise.all([rebind, shutdown]);
      expect(closes).toBe(2);
      expect(await f.paneValue()).toBe("");
      expect(n.errors).toEqual([]);
    } finally {
      release();
      close.mockRestore();
    }
  });

  it("keeps native automatic recovery working until the retry settles", async () => {
    const f = await fixture();
    const n = await nativeSession(f, "tui", true);
    const retryEvents: string[] = [];
    n.session.subscribe((event) => {
      if (event.type.startsWith("auto_retry_")) retryEvents.push(event.type);
    });
    const gate = responseGate();
    n.provider.setResponses([
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "429 rate limit fixture" }),
      gate.step,
    ]);
    const run = n.session.prompt("Recover from a transient local provider error.");
    await gate.entered;
    try {
      await expect
        .poll(() => f.paneValue(), { timeout: 7_000 })
        .toMatch(/^working\|[01]\|#123456\|0$/);
      expect(retryEvents, "native retry really occurred").toContain("auto_retry_start");
    } finally {
      gate.release();
      await run;
    }
    await expect.poll(() => f.paneValue(), { timeout: 7_000 }).toMatch(/^done\|[01]\|#345678\|0$/);
    expect(n.provider.state.callCount, "retry consumed exactly two responses").toBe(2);
    expect(n.errors, "no native extension errors").toEqual([]);
  });

  it("keeps cancelled overflow recovery idle despite the preceding response error", async () => {
    const f = await fixture();
    const n = await nativeSession(f);
    n.provider.setResponses([fauxAssistantMessage("history ".repeat(200))]);
    await n.session.prompt("Create synthetic history for recovery compaction.");
    n.session.setAutoCompactionEnabled(true);
    const gate = responseGate();
    n.provider.setResponses([
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "maximum context length is 16384 tokens",
      }),
      gate.step,
    ]);
    const run = n.session.prompt("Trigger context overflow recovery.");
    await gate.entered;
    try {
      await expect
        .poll(() => f.paneValue(), { timeout: 7_000 })
        .toMatch(/^working\|[01]\|#123456\|0$/);
      n.session.abortCompaction();
      await run;
    } finally {
      gate.release();
    }
    await expect.poll(() => f.paneValue(), { timeout: 7_000 }).toMatch(/^idle\|[01]\|colour8\|0$/);
    expect(n.errors, "no native extension errors").toEqual([]);
  });

  it("uses native manual compaction and resets status on a repeated session start", async () => {
    const f = await fixture();
    const n = await nativeSession(f);
    await expect.poll(() => f.paneValue(), { timeout: 7_000 }).toMatch(/^idle\|[01]\|colour8\|0$/);
    // Real compaction consumes native conversation history and the local provider.
    n.provider.setResponses([fauxAssistantMessage("history ".repeat(200))]);
    await n.session.prompt("Create history for manual compaction.");
    const compactGate = responseGate();
    n.provider.setResponses([compactGate.step]);
    const compacting = n.session.compact("Summarize this synthetic conversation.");
    await compactGate.entered;
    try {
      await expect
        .poll(() => f.paneValue(), { timeout: 7_000 })
        .toMatch(/^working\|[01]\|#123456\|0$/);
    } finally {
      compactGate.release();
      await compacting;
    }
    await expect.poll(() => f.paneValue(), { timeout: 7_000 }).toMatch(/^done\|[01]\|#345678\|0$/);
    expect(n.session.sessionManager.getEntries().some((entry) => entry.type === "compaction")).toBe(
      true,
    );
    const previousOwner = await f.command(
      "display-message",
      "-p",
      "-t",
      f.pane,
      "#{@pi_agent_owner}",
    );
    // Public rebinding emits session_start again. This proves handler replacement,
    // not AgentSessionRuntime's separate session-file switching implementation.
    await n.session.bindExtensions({});
    await expect.poll(() => f.paneValue(), { timeout: 7_000 }).toMatch(/^idle\|[01]\|colour8\|0$/);
    await expect
      .poll(
        async () => {
          const owner = await f.command(
            "display-message",
            "-p",
            "-t",
            f.pane,
            "#{@pi_agent_owner}",
          );
          return owner !== "" && owner !== previousOwner;
        },
        { timeout: 7_000, message: "session start claims a new owner" },
      )
      .toBe(true);
    expect(n.uiCalls, "no extension UI modifications").toEqual([]);
    expect(n.errors, "no native extension errors").toEqual([]);
    await n.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    expect(await f.paneValue(), "shutdown drains pane metadata").toBe("");
    expect(await f.indicator(), "shutdown drains window metadata").toBe("");
  }, 30_000);

  it.each(["failure", "cancellation"] as const)(
    "settles native manual compaction %s",
    async (outcome) => {
      const f = await fixture();
      const n = await nativeSession(f);
      n.provider.setResponses([fauxAssistantMessage("history ".repeat(200))]);
      await n.session.prompt("Create synthetic history for compaction.");
      await expect
        .poll(() => f.paneValue(), { timeout: 7_000 })
        .toMatch(/^done\|[01]\|#345678\|0$/);
      if (outcome === "failure") {
        n.provider.setResponses([
          fauxAssistantMessage("", {
            stopReason: "error",
            errorMessage: "fixture compaction failure",
          }),
        ]);
        await expect(n.session.compact("Summarize.")).rejects.toThrow();
        await expect
          .poll(() => f.paneValue(), { timeout: 7_000 })
          .toMatch(/^error\|[01]\|colour196\|0$/);
      } else {
        const gate = responseGate();
        n.provider.setResponses([gate.step]);
        const compacting = n.session.compact("Summarize.");
        // Attach the rejection observer before cancelling to avoid an unhandled rejection.
        const rejected = expect(compacting).rejects.toThrow();
        await gate.entered;
        try {
          await expect
            .poll(() => f.paneValue(), { timeout: 7_000 })
            .toMatch(/^working\|[01]\|#123456\|0$/);
          n.session.abortCompaction();
          await rejected;
        } finally {
          gate.release();
        }
        await expect
          .poll(() => f.paneValue(), { timeout: 7_000 })
          .toMatch(/^idle\|[01]\|colour8\|0$/);
      }
      expect(n.errors, "no native extension errors").toEqual([]);
    },
  );

  it.each(["print", "rpc"] as const)(
    "has no tmux or UI side effects in native %s mode",
    async (mode) => {
      const f = await fixture();
      const n = await nativeSession(f, mode);
      n.provider.setResponses([fauxAssistantMessage("non-interactive completion")]);
      const stdout = vi.spyOn(process.stdout, "write");
      try {
        await n.session.prompt("Complete without TUI effects.");
        expect(
          stdout.mock.calls.map(([value]) => String(value)),
          "non-TUI emits no terminal output",
        ).toEqual([]);
      } finally {
        stdout.mockRestore();
      }
      expect(await f.paneValue(), "non-TUI pane remains untouched").toBe("");
      expect(await f.indicator(), "non-TUI window remains untouched").toBe("");
      expect(n.uiCalls, "non-TUI UI remains untouched").toEqual([]);
      expect(n.errors, "no native extension errors").toEqual([]);
    },
  );
});
