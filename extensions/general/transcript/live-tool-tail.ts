import {
  truncateToVisualLines,
  type ExtensionAPI,
  type Theme,
  type ToolExecutionStartEvent,
  type ToolExecutionUpdateEvent,
} from "@earendil-works/pi-coding-agent";
import { Box, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import { isObject } from "../../_shared/object";
import {
  displayToolTextLines,
  shortDescription,
  type NativeToolRenderContext,
} from "../../_shared/tool-render";
import { PANEL_INSET, insetComponent } from "./panel";
import type { SessionView } from "./session-view";

const INLINE_OUTPUT_LINES = 10;
const SOURCE_LIMIT = 4096;
const BLOCK_LIMIT = 32;

type RunningCall = { rootId: string; invalidate?: () => void };
export type LivePreview = { label: string; text: string };
type ToolPreview = LivePreview & { source: string };
type InlineOwner = { rootId: string; callId: string };
type RowContext = Pick<
  NativeToolRenderContext,
  "toolCallId" | "invalidate" | "outputPad" | "executionStarted" | "isPartial"
>;

function outputTail(result: unknown): string {
  if (!isObject(result) || !Array.isArray(result.content)) return "";
  const parts: string[] = [];
  let remaining = SOURCE_LIMIT;
  for (const part of result.content.slice(-BLOCK_LIMIT).reverse()) {
    if (!isObject(part) || part.type !== "text" || typeof part.text !== "string" || !part.text)
      continue;
    const text = part.text.slice(-remaining).replace(/^[\uDC00-\uDFFF]/u, "");
    parts.push(text);
    remaining -= text.length + 1;
    if (remaining <= 0) break;
  }
  return displayToolTextLines(parts.reverse().join("\n")).join("\n").trimEnd();
}

function livePreviewPanel(
  read: () => LivePreview | undefined,
  theme: Pick<Theme, "fg" | "bg">,
  outputPad: () => number,
): Component {
  let cache:
    | { width: number; preview: LivePreview; padding: number; lines: readonly string[] }
    | undefined;
  const box = new Box(0, 0, (line) => theme.bg("toolPendingBg", line));
  box.addChild({
    render(width) {
      const preview = read();
      if (!preview) return [];
      const padding = Math.min(outputPad(), Math.max(0, Math.floor((width - 2) / 2)));
      if (cache?.preview !== preview || cache.width !== width || cache.padding !== padding) {
        const label = truncateToWidth(theme.fg("success", preview.label), width - padding * 2);
        const { visualLines } = truncateToVisualLines(
          preview.text,
          INLINE_OUTPUT_LINES,
          width,
          padding,
        );
        cache = {
          width,
          preview,
          padding,
          lines: [
            " ".repeat(padding) + label,
            ...visualLines.map((line) => truncateToWidth(line, width, "")),
          ],
        };
      }
      return cache.lines;
    },
    invalidate() {
      cache = undefined;
    },
  });
  return insetComponent(box, PANEL_INSET);
}

export class LiveToolTail {
  private readonly calls = new Map<string, RunningCall>();
  private readonly previews = new Map<string, Map<string, ToolPreview>>();
  private inlineOwner: InlineOwner | undefined;
  private detailsVisible: (() => boolean) | undefined;
  private pendingRoot: string | undefined;
  private pendingRedraw: ReturnType<typeof setImmediate> | undefined;

  setView(detailsVisible?: () => boolean): void {
    this.clear();
    this.detailsVisible = detailsVisible;
  }

  clear(): void {
    this.calls.clear();
    this.previews.clear();
    this.inlineOwner = undefined;
    this.pendingRoot = undefined;
    if (this.pendingRedraw) clearImmediate(this.pendingRedraw);
    this.pendingRedraw = undefined;
  }

  start({
    toolCallId,
    parentToolCallId,
  }: Pick<ToolExecutionStartEvent, "toolCallId" | "parentToolCallId">): void {
    if (!this.detailsVisible) return;
    const rootId = parentToolCallId
      ? (this.calls.get(parentToolCallId)?.rootId ?? parentToolCallId)
      : toolCallId;
    this.calls.set(toolCallId, { rootId });
  }

  update({
    toolCallId,
    toolName,
    partialResult,
  }: Pick<ToolExecutionUpdateEvent, "toolCallId" | "toolName" | "partialResult">): void {
    const call = this.calls.get(toolCallId);
    if (!call || !this.calls.has(call.rootId)) return;
    const text = outputTail(partialResult);
    if (!text) return;
    let previews = this.previews.get(call.rootId);
    if (!previews) this.previews.set(call.rootId, (previews = new Map()));
    if (text === previews.get(toolCallId)?.text && this.inlineOwner !== undefined) return;
    this.inlineOwner ??= { rootId: call.rootId, callId: toolCallId };
    const nested = call.rootId !== toolCallId;
    const label = nested ? `Running · ${shortDescription(toolName, { oneLine: true })}` : "Running";
    previews.delete(toolCallId);
    previews.set(toolCallId, { source: toolCallId, label, text });
    // Pi repaints direct updates itself, but a nested call has no transcript row.
    if (nested) this.requestRedraw(call.rootId);
  }

  end(id: string): void {
    const root = this.calls.get(id)?.rootId;
    this.calls.delete(id);
    if (!root) return;
    if (this.inlineOwner?.rootId === root && (root === id || this.inlineOwner.callId === id)) {
      this.inlineOwner = undefined;
    }
    if (root === id) this.previews.delete(root);
    else if (this.previews.get(root)?.delete(id)) this.requestRedraw(root);
  }

  ownsRow(id: string): boolean {
    return this.visiblePreview(id) !== undefined;
  }

  previewFor(id: string): ToolPreview | undefined {
    if (this.detailsVisible?.() !== false) return;
    let latest: ToolPreview | undefined;
    for (const preview of this.previews.get(id)?.values() ?? []) latest = preview;
    return latest;
  }

  private visiblePreview(id: string): LivePreview | undefined {
    const owner = this.inlineOwner;
    return owner?.rootId === id && this.detailsVisible?.() === false
      ? this.previews.get(id)?.get(owner.callId)
      : undefined;
  }

  private requestRedraw(rootId: string): void {
    if (this.detailsVisible?.() !== false) return;
    this.pendingRoot = rootId;
    if (this.pendingRedraw) return;
    this.pendingRedraw = setImmediate(() => {
      const root = this.pendingRoot;
      this.pendingRoot = undefined;
      this.pendingRedraw = undefined;
      if (root !== undefined) this.calls.get(root)?.invalidate?.();
    });
  }

  row(
    context: RowContext,
    component: Component,
    theme: Pick<Theme, "fg" | "bg">,
    showInline = () => true,
  ): Component {
    const { toolCallId, invalidate, outputPad } = context;
    const call = this.calls.get(toolCallId);
    if (!context.executionStarted || !context.isPartial || call?.rootId !== toolCallId) {
      return component;
    }
    call.invalidate = invalidate;
    const panel = livePreviewPanel(
      () => this.visiblePreview(toolCallId),
      theme,
      () => outputPad,
    );
    return {
      render(width) {
        const header = component.render(width);
        const lines = width > 0 && showInline() ? panel.render(width) : [];
        return lines.length ? [...header, ...lines] : header;
      },
      invalidate() {
        panel.invalidate();
        component.invalidate();
      },
    };
  }
}

export function bindLiveToolTail(pi: Pick<ExtensionAPI, "on">, view: SessionView): LiveToolTail {
  const live = new LiveToolTail();
  pi.on("session_start", () => live.setView(view.interactive ? view.toolsExpanded : undefined));
  pi.on("session_shutdown", () => live.setView());
  pi.on("agent_end", () => live.clear());
  pi.on("tool_execution_start", (event) => live.start(event));
  pi.on("tool_execution_update", (event) => live.update(event));
  pi.on("tool_execution_end", ({ toolCallId }) => live.end(toolCallId));
  return live;
}
