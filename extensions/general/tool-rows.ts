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
  replaceControlCharacters,
  stripTerminalSequences,
  truncateToWidth,
  type Component,
} from "@earendil-works/pi-tui";
import {
  shortDescription,
  toolResultText,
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

function rowComponent(line: (width: number) => string): Component {
  return { render: (width) => [line(width)], invalidate() {} };
}

interface RowState {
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

function appendChildren(container: Container, calls: readonly ChildCall[], theme: Theme): void {
  let cost = 0;
  for (const [index, call] of calls.entries()) {
    const last = index === calls.length - 1;
    const branch = last ? "└─" : "├─";
    const continuation = last ? "        " : "     │  ";
    const args = childPreview(call);
    const row = { ...call, name: singleLine(call.name), args };
    container.addChild(rowComponent((width) => rowLine(row, `     ${branch} `, width, theme)));
    if (call.error) {
      const message = stripTerminalSequences(call.error).split("\n").map(replaceControlCharacters);
      container.addChild(
        new Text(message.map((line) => continuation + theme.fg("error", line)).join("\n"), 0, 0),
      );
    }
    if (call.cost) cost += call.cost;
  }
  if (cost) {
    const dollars = cost >= 0.01 ? cost.toFixed(2) : cost.toPrecision(2);
    container.addChild(new Text(theme.fg("muted", `    Model calls: $${dollars}`), 0, 0));
  }
}

export const compactToolRows: ToolRendererResolver = (name, next) => {
  const native = next();
  const toolName = singleLine(name);
  const codemode = name === "codemode";
  const renderers: ToolRenderers = {
    renderShell: "self",
    renderCall(args, theme, context) {
      const state = rowState(context);
      const preview = codemode ? "" : argumentPreview(name, args);
      const result = new Container();
      // Pi calls renderCall before renderResult. Read the child snapshot at layout time.
      result.addChild(
        rowComponent((width) =>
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
      const { calls, body } = codemode ? splitCodemodeResult(result) : { calls: [], body: result };
      state.summary = codemode ? callSummary(calls) : undefined;
      const container = new Container();
      if (options.expanded) appendChildren(container, calls, theme);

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
        const text = toolResultText(result);
        if (text)
          container.addChild(
            new Text(theme.fg(context.isError ? "error" : "toolOutput", text), 0, 0),
          );
      }
      return container;
    },
  };
  return renderers;
};
