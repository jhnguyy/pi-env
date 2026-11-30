import {
  highlightCode,
  type AgentToolResult,
  type CodemodeToolDetails,
  type Theme,
  type ToolRenderers,
  type ToolRendererResolver,
} from "@earendil-works/pi-coding-agent";
import {
  Container,
  Spacer,
  Text,
  getCapabilities,
  imageFallback,
  replaceControlCharacters,
  stripTerminalSequences,
  truncateToWidth,
  type Component,
} from "@earendil-works/pi-tui";
import { isObject } from "../_shared/object";
import {
  readToolCallSummary,
  shortDescription,
  type NativeToolRenderContext,
} from "../_shared/tool-render";
import { DETAIL_INSET, ToolDetailPanel } from "./tool-detail-panel";
import type { ToolSummaryGroups } from "./tool-summary-groups";

type ChildCall = Omit<CodemodeToolDetails["calls"][number], "id">;
type RowStatus = ChildCall["status"];

const statusStyle = {
  running: ["warning", "…"],
  ok: ["success", "✓"],
  error: ["error", "✗"],
  cancelled: ["muted", "⊘"],
} as const satisfies Record<RowStatus, readonly [string, string]>;

const oneLine = { oneLine: true } as const;

function argumentPreview(name: string, fields: unknown): string {
  if (!isObject(fields)) return "";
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
  if (visible.length) return visible.map((value) => shortDescription(value, oneLine)).join(" ");
  return shortDescription(Object.keys(fields).join(", "), oneLine);
}

function childPreview(call: ChildCall): string {
  if (!call.args) return "";
  if (call.name === "models.classify" || call.name === "models.generateImages") {
    return shortDescription(call.args, oneLine);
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

function rowLine(row: Row, tree: string, width: number, theme: Theme, origin = 0): string {
  const [role, icon] = statusStyle[row.status];
  const heading = `${theme.fg("muted", tree)}${theme.fg(role, icon)} `;
  // Anchor the grid to the viewport. Tree indentation consumes tool-name space, not argument space.
  const timeWidth = 9;
  const timeStart = width - timeWidth;
  const toolStart = tree.length + 2;
  if (timeStart - toolStart < 2) {
    return truncateToWidth(`${heading}${theme.fg("toolTitle", row.name)}`, width, "…");
  }
  const argsStart = Math.min(28, Math.max(15, Math.floor((width + origin) / 3) + 4)) - origin;
  const argsWidth = timeStart - argsStart - 1;
  const toolEnd = argsWidth > 0 ? argsStart : timeStart;
  const tool = truncateToWidth(row.name, toolEnd - toolStart - 1, "…", true);
  const args = argsWidth > 0 ? ` ${truncateToWidth(row.args, argsWidth, "…", true)}` : "";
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

function isChildCall(call: unknown): call is ChildCall {
  return (
    isObject(call) &&
    typeof call.name === "string" &&
    typeof call.args === "string" &&
    typeof call.status === "string" &&
    Object.hasOwn(statusStyle, call.status) &&
    (call.durationMs === undefined || typeof call.durationMs === "number") &&
    (call.error === undefined || typeof call.error === "string") &&
    (call.cost === undefined || typeof call.cost === "number")
  );
}

function codemodeCalls(details: unknown): ChildCall[] {
  return isObject(details) && Array.isArray(details.calls) ? details.calls.filter(isChildCall) : [];
}

function callSummary(calls: readonly ChildCall[], theme: Theme): string {
  if (!calls.length) return theme.fg("muted", "script");
  const failed = calls.filter((call) => call.status === "error").length;
  const cancelled = calls.filter((call) => call.status === "cancelled").length;
  const parts = [theme.fg("muted", `${calls.length} ${calls.length === 1 ? "call" : "calls"}`)];
  if (failed) parts.push(theme.fg("error", `${failed} failed`));
  if (cancelled) parts.push(theme.fg("muted", `${cancelled} cancelled`));
  return parts.join(theme.fg("muted", " · "));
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
        const mimeType = shortDescription(part.mimeType ?? "", oneLine) || "image/unknown";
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
  container: ToolDetailPanel,
  calls: readonly ChildCall[],
  theme: Theme,
  outputPad: number,
): void {
  let priced = 0;
  let total = 0;
  for (const [index, call] of calls.entries()) {
    const last = index === calls.length - 1;
    const branch = last ? "└─" : "├─";
    const row = {
      ...call,
      name: shortDescription(call.name, oneLine),
      args: theme.fg("muted", childPreview(call)),
    };
    container.addChild(
      rowComponent(outputPad, (width) => rowLine(row, `${branch} `, width, theme, DETAIL_INSET)),
    );
    const childPad = outputPad + 5;
    if (call.error) {
      const message = displayLines(call.error).map((line) => theme.fg("error", line));
      container.addChild(new Text(message.join("\n"), childPad, 0));
    }
    if (call.cost && Number.isFinite(call.cost)) {
      priced++;
      total += call.cost;
      container.addChild(new Text(theme.fg("muted", dollars(call.cost)), childPad, 0));
    }
  }
  if (priced > 1) {
    container.addChild(new Text(theme.fg("muted", `Model calls: ${dollars(total)}`), outputPad, 0));
  }
}

// Codemode returns this envelope as a distinct text block; the compact row already shows its status and time.
const codemodeHeader = /^Script (?:completed|failed)\nWall time [\d.]+ seconds\nOutput:\n$/u;

function renderCodemodeDetails(
  calls: readonly ChildCall[],
  result: AgentToolResult<unknown>,
  theme: Theme,
  context: NativeToolRenderContext,
): ToolDetailPanel {
  const panel = new ToolDetailPanel(theme, context);
  appendChildren(panel, calls, theme, context.outputPad);
  const args: unknown = context.args;
  const script =
    isObject(args) && typeof args.code === "string"
      ? displayLines(args.code).join("\n").trimEnd()
      : "";
  if (script)
    appendSection(
      panel,
      "Script",
      highlightCode(script, "javascript").join("\n"),
      theme,
      context.outputPad,
    );
  const [first, ...rest] = result.content;
  const content = first?.type === "text" && codemodeHeader.test(first.text) ? rest : result.content;
  const output = fallbackOutput({ ...result, content }, context.showImages).trimEnd();
  if (output)
    appendSection(
      panel,
      "Output",
      theme.fg(context.isError ? "error" : "toolOutput", output),
      theme,
      context.outputPad,
    );
  return panel;
}

function appendSection(
  panel: ToolDetailPanel,
  label: string,
  text: string,
  theme: Theme,
  outputPad: number,
): void {
  if (panel.children.length) panel.addChild(new Spacer(1));
  const inset = outputPad + 2;
  panel.addChild(new Text(theme.fg("toolTitle", theme.bold(label)), inset, 0));
  panel.addChild(new Text(text, inset, 0));
}

export function compactToolRows(
  name: string,
  next: Parameters<ToolRendererResolver>[1],
  groups?: ToolSummaryGroups,
): ToolRenderers {
  const native = next();
  const staticCall = native?.renderCall ?? (() => new Container());
  const staticResult = native?.renderResult ?? (() => new Container());
  const toolName = shortDescription(name, oneLine);
  const codemode = name === "codemode";
  const renderers: ToolRenderers = {
    renderShell: "self",
    renderCall(args, theme, context) {
      const state = rowState(context);
      // Pi creates a TUI row before execution starts, including rows reconstructed on resume.
      // Static export instead starts with an already-executing context and renders each slot separately.
      state.interactive ??= !context.executionStarted;
      if (!state.interactive) return staticCall(args, theme, context);

      // The native expanded view owns both its heading and any call/result coordination.
      if (!codemode && context.expanded && native?.renderCall) {
        const panel = new ToolDetailPanel(theme, context);
        state.nativeCall = native.renderCall(args, theme, {
          ...context,
          lastComponent: state.nativeCall,
        });
        panel.addChild(state.nativeCall);
        return panel;
      }

      const summary = codemode ? undefined : readToolCallSummary(native?.renderCall, args);
      const preview =
        summary === undefined ? argumentPreview(name, args) : shortDescription(summary, oneLine);
      // Pi calls renderCall before renderResult. Read the child snapshot at layout time.
      const component = rowComponent(context.outputPad, (width) =>
        rowLine(
          {
            name: toolName,
            args: codemode
              ? (state.summary ?? theme.fg("muted", "script"))
              : theme.fg("muted", preview),
            status: context.isPartial ? "running" : context.isError ? "error" : "ok",
            durationMs: context.durationMs,
          },
          "  └─ ",
          width,
          theme,
        ),
      );
      return groups?.row(context.toolCallId, component) ?? component;
    },
    renderResult(result, options, theme, context) {
      const state = rowState(context);
      if (!state.interactive) return staticResult(result, options, theme, context);
      groups?.setImageBoundary(
        context.toolCallId,
        result.content.some((part) => part.type === "image"),
      );

      if (codemode) {
        const calls = codemodeCalls(result.details);
        state.summary = callSummary(calls, theme);
        return options.expanded
          ? renderCodemodeDetails(calls, result, theme, context)
          : new Container();
      }

      const panel = new ToolDetailPanel(theme, context);

      // An opened native renderer may have started a timer. Forward completion even if closed.
      if (
        native?.renderResult &&
        (options.expanded || (!options.isPartial && state.nativeResult))
      ) {
        state.nativeResult = native.renderResult(result, options, theme, {
          ...context,
          lastComponent: state.nativeResult,
        });
        if (options.expanded) panel.addChild(state.nativeResult);
      } else if (options.expanded) {
        panel.addChild(fallbackResult(result, theme, context));
      }
      return panel;
    },
  };
  return renderers;
}
