import {
  type AgentToolResult,
  type Theme,
  type ToolRenderers,
  type ToolRendererResolver,
} from "@earendil-works/pi-coding-agent";
import {
  Container,
  Text,
  getCapabilities,
  imageFallback,
  type Component,
} from "@earendil-works/pi-tui";
import { isObject } from "../../values/object";
import {
  displayToolTextLines,
  readToolCallSummary,
  shortDescription,
  type NativeToolRenderContext,
} from "../tool-rendering/tool-render";
import { codemodeCalls, type CodemodeChild } from "./codemode-calls";
import type { LiveToolTail } from "./live-tool-tail";
import { PANEL_INSET, insetComponent, toolDetailPanel } from "./panel";
import { summaryRow } from "./row";
import type { ToolSummaryGroups } from "./tool-summary-groups";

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
  if (visible.length) return visible.map((value) => shortDescription(value)).join(" ");
  return shortDescription(Object.keys(fields).join(", "));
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

function callSummary(calls: readonly CodemodeChild[], theme: Theme): string {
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
    theme.fg("muted", `${shortDescription(name)}: ${count}`),
  );
  if (failed) parts.push(theme.fg("error", `${failed} failed`));
  if (cancelled) parts.push(theme.fg("muted", `${cancelled} cancelled`));
  return parts.join(theme.fg("muted", " · "));
}

function fallbackOutput(result: AgentToolResult<unknown>, showImages: boolean): string {
  const imagesVisible = showImages && Boolean(getCapabilities().images);
  return result.content
    .flatMap((part) => {
      if (part.type === "text") return displayToolTextLines(part.text);
      if (part.type === "image" && (!imagesVisible || !part.data || !part.mimeType)) {
        const mimeType = shortDescription(part.mimeType ?? "") || "image/unknown";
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
  const toolName = shortDescription(name);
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
        summary === undefined ? argumentPreview(name, args) : shortDescription(summary);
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
      const detail = toolDetailPanel(theme, context, renderShell === "self");
      if (nativeCall) {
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
        () => !state.nativeCall || groups.isProjecting(),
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
        state.summary = callSummary(codemodeCalls(result.details), theme);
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
