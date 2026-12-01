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
  type Component,
} from "@earendil-works/pi-tui";
import { Schema } from "effect";
import { isObject } from "../../_shared/object";
import {
  displayToolTextLines,
  readToolCallSummary,
  shortDescription,
  type NativeToolRenderContext,
} from "../../_shared/tool-render";
import type { LiveToolTail } from "./live-tool-tail";
import { PANEL_INSET, insetComponent, toolDetailPanel } from "./panel";
import { summaryRow } from "./row";
import type { ToolSummaryGroups } from "./tool-summary-groups";

type ChildCall = Omit<CodemodeToolDetails["calls"][number], "id">;
const oneLine = { oneLine: true } as const;
const empty: Component = { render: () => [], invalidate() {} };
const isShell = (name: string) => name === "bash" || name === "powershell";

function argumentPreview(name: string, fields: unknown): string {
  if (!isObject(fields)) return "";
  // Avoid dumping arbitrary values (including bodies, prompts and credentials) into the transcript.
  const primary = isShell(name)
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

interface RowState {
  interactive?: boolean;
  summary?: string;
  hasResult?: boolean;
  detail?: ReturnType<typeof toolDetailPanel>;
  nativeCall?: Component;
  nativeResult?: Component;
  awaitingNativeCompletion?: boolean;
}

const compactState = Symbol("pi-env compact tool row");

function rowState(context: NativeToolRenderContext): RowState {
  const state: { [compactState]?: RowState } = context.state;
  return (state[compactState] ??= {});
}

const isChildCall: (call: unknown) => call is ChildCall = Schema.is(
  Schema.Struct({
    name: Schema.String,
    args: Schema.String,
    status: Schema.Literals(["running", "ok", "error", "cancelled"]),
    durationMs: Schema.optional(Schema.Number),
    error: Schema.optional(Schema.String),
    cost: Schema.optional(Schema.Number),
  }),
);

function codemodeCalls(details: unknown): ChildCall[] {
  return isObject(details) && Array.isArray(details.calls) ? details.calls.filter(isChildCall) : [];
}

function callSummary(calls: readonly ChildCall[], theme: Theme): string {
  if (!calls.length) return theme.fg("muted", "script");
  const counts = new Map<string, number>();
  let failed = 0;
  let cancelled = 0;
  for (const { name, status } of calls) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
    if (status === "error") failed++;
    if (status === "cancelled") cancelled++;
  }
  const parts = Array.from(counts, ([name, count]) =>
    theme.fg("muted", `${shortDescription(name, oneLine)}: ${count}`),
  );
  if (failed) parts.push(theme.fg("error", `${failed} failed`));
  if (cancelled) parts.push(theme.fg("muted", `${cancelled} cancelled`));
  return parts.join(theme.fg("muted", " · "));
}

function dollars(cost: number): string {
  return `$${cost >= 0.01 ? cost.toFixed(2) : cost.toPrecision(2)}`;
}

function fallbackOutput(result: AgentToolResult<unknown>, showImages: boolean): string {
  const imagesVisible = showImages && Boolean(getCapabilities().images);
  return result.content
    .flatMap((part) => {
      if (part.type === "text") return displayToolTextLines(part.text);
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
  return new Text(theme.fg(context.isError ? "error" : "toolOutput", text), 0, 0);
}

function appendChildren(
  container: ReturnType<typeof toolDetailPanel>,
  calls: readonly ChildCall[],
  theme: Theme,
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
    const tree = `  ${branch} `;
    container.addChild(summaryRow(() => row, tree, 0, theme, PANEL_INSET));
    const childPad = tree.length + 2;
    if (call.error) {
      const message = displayToolTextLines(call.error).map((line) => theme.fg("error", line));
      container.addChild(new Text(message.join("\n"), childPad, 0));
    }
    if (call.cost && Number.isFinite(call.cost)) {
      priced++;
      total += call.cost;
      container.addChild(new Text(theme.fg("muted", dollars(call.cost)), childPad, 0));
    }
  }
  if (priced > 1) {
    container.addChild(new Text(theme.fg("muted", `Model calls: ${dollars(total)}`), 0, 0));
  }
}

// Codemode returns this envelope as a distinct text block; the compact row already shows its status and time.
const codemodeHeader = /^Script (?:completed|failed)\nWall time [\d.]+ seconds\nOutput:\n$/u;

function appendCodemodeDetails(
  panel: ReturnType<typeof toolDetailPanel>,
  calls: readonly ChildCall[],
  result: AgentToolResult<unknown>,
  theme: Theme,
  context: NativeToolRenderContext,
): void {
  appendChildren(panel, calls, theme);
  const args: unknown = context.args;
  const script =
    isObject(args) && typeof args.code === "string"
      ? displayToolTextLines(args.code).join("\n").trimEnd()
      : "";
  const [first, ...rest] = result.content;
  const content = first?.type === "text" && codemodeHeader.test(first.text) ? rest : result.content;
  const output = fallbackOutput({ ...result, content }, context.showImages).trimEnd();
  const sections = [
    ["Script", script && highlightCode(script, "javascript").join("\n")],
    ["Output", output && theme.fg(context.isError ? "error" : "toolOutput", output)],
  ] as const;
  for (const [label, text] of sections) {
    if (!text) continue;
    if (panel.children.length) panel.addChild(new Spacer(1));
    const heading = theme.fg("toolTitle", theme.bold(label));
    panel.addChild(new Text(`${heading}\n${text}`, 0, 0));
  }
}

function anchoredCall(header: Component, detail: Component, showHeader: () => boolean): Component {
  const layout = new Container();
  const compact = [header, detail];
  const native = [detail];
  return {
    render(width) {
      layout.children = showHeader() ? compact : native;
      return layout.render(width);
    },
    invalidate() {
      header.invalidate();
      detail.invalidate();
    },
    handleMouse: (event) => layout.handleMouse(event),
  };
}

export function compactToolRows(
  name: string,
  next: Parameters<ToolRendererResolver>[1],
  groups: ToolSummaryGroups,
  live: LiveToolTail,
): ToolRenderers {
  const { renderCall: nativeCall, renderResult: nativeResult, renderShell } = next() ?? {};
  const toolName = shortDescription(name, oneLine);
  const codemode = name === "codemode";
  const renderers: ToolRenderers = {
    renderShell: "self",
    renderCall(args, theme, context) {
      const state = rowState(context);
      // Pi creates a TUI row before execution starts, including rows reconstructed on resume.
      // Static export instead starts with an already-executing context and renders each slot separately.
      state.interactive ??= !context.executionStarted;
      if (!state.interactive) return nativeCall?.(args, theme, context) ?? empty;

      state.detail = undefined;
      const summary = codemode ? undefined : readToolCallSummary(nativeCall, args);
      const preview =
        summary === undefined ? argumentPreview(name, args) : shortDescription(summary, oneLine);
      // Pi calls renderCall before renderResult. Read the child snapshot at layout time.
      const component = summaryRow(
        () => ({
          name: toolName,
          args: codemode
            ? (state.summary ?? theme.fg("muted", "script"))
            : theme.fg("muted", preview),
          status: context.isPartial ? "running" : context.isError ? "error" : "ok",
          durationMs: context.durationMs,
          expanded: groups.isProjecting() && state.hasResult ? context.expanded : undefined,
        }),
        undefined,
        context.outputPad,
        theme,
      );
      if (!context.expanded) {
        return groups.row(
          context.toolCallId,
          live.row(context, component, theme, () => !groups.isProjecting()),
        );
      }

      // Pi calls renderCall before renderResult. Keep both native components in one shell,
      // rather than framing each slot separately, and leave self-framed renderers alone.
      groups.removeSummary(context.toolCallId);
      const detail = toolDetailPanel(theme, context, !codemode && renderShell === "self");
      if (!codemode && nativeCall) {
        try {
          state.nativeCall = nativeCall(args, theme, {
            ...context,
            lastComponent: state.nativeCall,
          });
          detail.addChild(state.nativeCall);
        } catch {
          // Keep the disclosure and let the result renderer supply the detail.
          state.nativeCall = undefined;
        }
      }
      state.detail = detail;
      return anchoredCall(
        component,
        insetComponent(detail, PANEL_INSET),
        () => codemode || !state.nativeCall || groups.isProjecting(),
      );
    },
    renderResult(result, options, theme, context) {
      const state = rowState(context);
      if (!state.interactive) return nativeResult?.(result, options, theme, context) ?? empty;
      state.hasResult = true;
      groups.setImageBoundary(
        context.toolCallId,
        result.content.some((part) => part.type === "image"),
      );

      if (codemode) {
        const calls = codemodeCalls(result.details);
        state.summary = callSummary(calls, theme);
        if (state.detail) appendCodemodeDetails(state.detail, calls, result, theme, context);
        return empty;
      }

      // A partial renderer can acquire resources even if its display fails.
      if (
        nativeResult &&
        (options.expanded || (!options.isPartial && state.awaitingNativeCompletion))
      ) {
        state.awaitingNativeCompletion = options.isPartial;
        try {
          state.nativeResult = nativeResult(result, options, theme, {
            ...context,
            lastComponent: state.nativeResult,
          });
        } catch {
          // Fall back to the result text without discarding the shared frame.
          state.nativeResult = undefined;
        }
      }
      if (!options.expanded) return empty;
      const detail = state.nativeResult ?? fallbackResult(result, theme, context);
      if (!state.detail) return detail;
      state.detail.addChild(detail);
      return empty;
    },
  };
  return renderers;
}
