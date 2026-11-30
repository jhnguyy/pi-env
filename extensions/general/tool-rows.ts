import type {
  AgentToolResult,
  CodemodeToolDetails,
  Theme,
  ToolRenderers,
  ToolRendererResolver,
} from "@earendil-works/pi-coding-agent";
import {
  Container,
  Text,
  getCapabilities,
  imageFallback,
  replaceControlCharacters,
  stripTerminalSequences,
  truncateToWidth,
  type Component,
} from "@earendil-works/pi-tui";
import {
  readToolCallSummary,
  shortDescription,
  type NativeToolRenderContext,
} from "../_shared/tool-render";

type ChildCall = Omit<CodemodeToolDetails["calls"][number], "id">;
type RowStatus = ChildCall["status"];

const statusStyle = {
  running: ["warning", "…"],
  ok: ["success", "✓"],
  error: ["error", "✗"],
  cancelled: ["muted", "⊘"],
} as const satisfies Record<RowStatus, readonly [string, string]>;

function singleLine(text: string): string {
  return shortDescription(replaceControlCharacters(stripTerminalSequences(text)), {
    oneLine: true,
  });
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function argumentPreview(name: string, args: unknown): string {
  const fields = record(args);
  if (!fields) return "";
  // Avoid dumping arbitrary values (including bodies, prompts and credentials) into the transcript.
  const primary =
    name === "bash"
      ? fields.command
      : name === "grep" || name === "find"
        ? fields.pattern
        : fields.action;
  const visible = [primary, fields.path, fields.job_id].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  if (visible.length) return visible.map(singleLine).join(" ");
  const keys = Object.keys(fields);
  return keys.length ? singleLine(keys.join(", ")) : "";
}

function childPreview(call: ChildCall): string {
  if (!call.args) return "";
  if (call.name === "models.classify" || call.name === "models.generateImages") {
    return singleLine(call.args);
  }
  try {
    const args: unknown = JSON.parse(call.args);
    return argumentPreview(call.name, args);
  } catch {
    return "arguments truncated";
  }
}

function durationText(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 3_600_000) return `${(ms / 60_000).toFixed(1)} m`;
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

interface Row {
  status: RowStatus;
  name: string;
  args: string;
  durationMs?: number;
}

function rowLine(row: Row, tree: string, width: number, theme: Theme): string {
  const [role, icon] = statusStyle[row.status];
  const heading = `${theme.fg("muted", tree)}${theme.fg(role, icon)} `;
  // Anchor the grid to the viewport. Tree indentation consumes tool-name space, not argument space.
  const timeWidth = 9;
  const timeStart = width - timeWidth;
  const toolStart = tree.length + 2;
  if (timeStart - toolStart < 2) {
    return truncateToWidth(`${heading}${theme.fg("toolTitle", row.name)}`, width, "…");
  }
  const argsStart = Math.min(28, Math.max(15, Math.floor(width / 3) + 4));
  const argsWidth = timeStart - argsStart - 1;
  const toolEnd = argsWidth > 0 ? argsStart : timeStart;
  const tool = truncateToWidth(row.name, toolEnd - toolStart - 1, "…", true);
  const args =
    argsWidth > 0 ? ` ${theme.fg("muted", truncateToWidth(row.args, argsWidth, "…", true))}` : "";
  const duration = truncateToWidth(durationText(row.durationMs), timeWidth, "…").padStart(
    timeWidth,
  );
  return `${heading}${theme.fg("toolTitle", tool)}${args} ${theme.fg("dim", duration)}`;
}

function rowComponent(outputPad: number, line: (width: number) => string): Component {
  return {
    render(width) {
      const pad = Math.min(outputPad, Math.max(0, Math.floor((width - 1) / 2)));
      return [" ".repeat(pad) + line(width - 2 * pad)];
    },
    invalidate() {},
  };
}

interface RowState {
  interactive?: boolean;
  summary?: string;
  nativeCall?: Component;
  nativeResult?: Component;
}

const compactState = Symbol("pi-env compact tool row");

function rowState(context: NativeToolRenderContext): RowState {
  const state: { [compactState]?: RowState } = context.state;
  return (state[compactState] ??= {});
}

function isChildCall(value: unknown): value is ChildCall {
  const call = record(value);
  return (
    typeof call?.name === "string" &&
    typeof call.args === "string" &&
    typeof call.status === "string" &&
    Object.hasOwn(statusStyle, call.status) &&
    (call.durationMs === undefined || typeof call.durationMs === "number") &&
    (call.error === undefined || typeof call.error === "string") &&
    (call.cost === undefined || typeof call.cost === "number")
  );
}

function splitCodemodeResult(result: AgentToolResult<unknown>) {
  const details = record(result.details);
  if (!Array.isArray(details?.calls)) return { calls: [], body: result };
  // Replace the native child list without changing its script output or timing.
  return {
    calls: details.calls.filter(isChildCall),
    body: { ...result, details: { ...details, calls: [] } },
  };
}

function callSummary(calls: readonly ChildCall[]): string {
  if (!calls.length) return "script";
  const failed = calls.filter((call) => call.status === "error").length;
  const cancelled = calls.filter((call) => call.status === "cancelled").length;
  return `${calls.length} ${calls.length === 1 ? "call" : "calls"}${failed ? ` · ${failed} failed` : ""}${cancelled ? ` · ${cancelled} cancelled` : ""}`;
}

function dollars(cost: number): string {
  return `$${cost >= 0.01 ? cost.toFixed(2) : cost.toPrecision(2)}`;
}

function displayLines(text: string): string[] {
  return stripTerminalSequences(text)
    .replace(/\r/g, "")
    .replace(/\t/g, "   ")
    .split("\n")
    .map(replaceControlCharacters);
}

function fallbackOutput(result: AgentToolResult<unknown>, showImages: boolean): string {
  const imagesVisible = showImages && Boolean(getCapabilities().images);
  return result.content
    .flatMap((part) => {
      if (part.type === "text") return displayLines(part.text);
      if (part.type === "image" && (!imagesVisible || !part.data || !part.mimeType)) {
        const mimeType = singleLine(part.mimeType ?? "") || "image/unknown";
        return [imageFallback(mimeType)];
      }
      return [];
    })
    .join("\n");
}

function fallbackResult(
  result: AgentToolResult<unknown>,
  theme: Theme,
  context: NativeToolRenderContext,
): Component {
  const text = fallbackOutput(result, context.showImages);
  return new Text(theme.fg(context.isError ? "error" : "toolOutput", text), context.outputPad, 0);
}

function appendChildren(
  container: Container,
  calls: readonly ChildCall[],
  theme: Theme,
  outputPad: number,
): void {
  let priced = 0;
  let total = 0;
  for (const [index, call] of calls.entries()) {
    const last = index === calls.length - 1;
    const branch = last ? "└─" : "├─";
    const continuation = last ? "        " : "     │  ";
    const row = { ...call, name: singleLine(call.name), args: childPreview(call) };
    container.addChild(
      rowComponent(outputPad, (width) => rowLine(row, `     ${branch} `, width, theme)),
    );
    if (call.error) {
      const message = displayLines(call.error).map(
        (line) => continuation + theme.fg("error", line),
      );
      container.addChild(new Text(message.join("\n"), outputPad, 0));
    }
    if (call.cost && Number.isFinite(call.cost)) {
      priced++;
      total += call.cost;
      container.addChild(
        new Text(continuation + theme.fg("muted", dollars(call.cost)), outputPad, 0),
      );
    }
  }
  if (priced > 1) {
    container.addChild(
      new Text(theme.fg("muted", `    Model calls: ${dollars(total)}`), outputPad, 0),
    );
  }
}

export const compactToolRows: ToolRendererResolver = (name, next) => {
  const native = next();
  const staticCall = native?.renderCall ?? (() => new Container());
  const staticResult = native?.renderResult ?? (() => new Container());
  const toolName = singleLine(name);
  const codemode = name === "codemode";
  const renderers: ToolRenderers = {
    renderShell: "self",
    renderCall(args, theme, context) {
      const state = rowState(context);
      // Pi creates a TUI row before execution starts, including rows reconstructed on resume.
      // Static export instead starts with an already-executing context and renders each slot separately.
      state.interactive ??= !context.executionStarted;
      if (!state.interactive) return staticCall(args, theme, context);

      const summary = codemode ? undefined : readToolCallSummary(native?.renderCall, args);
      const preview = summary === undefined ? argumentPreview(name, args) : singleLine(summary);
      const result = new Container();
      // Pi calls renderCall before renderResult. Read the child snapshot at layout time.
      result.addChild(
        rowComponent(context.outputPad, (width) =>
          rowLine(
            {
              name: toolName,
              args: codemode ? (state.summary ?? "script") : preview,
              status: context.isPartial ? "running" : context.isError ? "error" : "ok",
              durationMs: context.durationMs,
            },
            "  └─ ",
            width,
            theme,
          ),
        ),
      );
      if (context.expanded && native?.renderCall) {
        state.nativeCall = native.renderCall(args, theme, {
          ...context,
          lastComponent: state.nativeCall,
        });
        result.addChild(state.nativeCall);
      }
      return result;
    },
    renderResult(result, options, theme, context) {
      const state = rowState(context);
      if (!state.interactive) return staticResult(result, options, theme, context);

      const { calls, body } = codemode ? splitCodemodeResult(result) : { calls: [], body: result };
      state.summary = codemode ? callSummary(calls) : undefined;
      const container = new Container();
      if (options.expanded) appendChildren(container, calls, theme, context.outputPad);

      // An opened native renderer may have started a timer. Forward completion even if closed.
      if (
        native?.renderResult &&
        (options.expanded || (!options.isPartial && state.nativeResult))
      ) {
        state.nativeResult = native.renderResult(body, options, theme, {
          ...context,
          lastComponent: state.nativeResult,
        });
        if (options.expanded) container.addChild(state.nativeResult);
      } else if (options.expanded) {
        container.addChild(fallbackResult(result, theme, context));
      }
      return container;
    },
  };
  return renderers;
};
