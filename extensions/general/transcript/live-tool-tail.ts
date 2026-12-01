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

const OUTPUT_LINES = 10;
const SOURCE_LIMIT = 4096;
const BLOCK_LIMIT = 32;

type RunningCall = { rootId: string; invalidate?: () => void };
type Preview = { callId: string; rootId: string; label: string; text: string };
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

export class LiveToolTail {
  private readonly calls = new Map<string, RunningCall>();
  private preview: Preview | undefined;
  private detailsVisible: (() => boolean) | undefined;
  private pendingRoot: string | undefined;
  private pendingRedraw: ReturnType<typeof setImmediate> | undefined;

  setView(detailsVisible?: () => boolean): void {
    this.clear();
    this.detailsVisible = detailsVisible;
  }

  clear(): void {
    this.calls.clear();
    this.preview = undefined;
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
    if (this.preview && this.preview.callId !== toolCallId) return;
    const call = this.calls.get(toolCallId);
    if (!call || !this.calls.has(call.rootId)) return;
    const text = outputTail(partialResult);
    if (!text || text === this.preview?.text) return;
    const nested = call.rootId !== toolCallId;
    const label = nested ? `Running · ${shortDescription(toolName, { oneLine: true })}` : "Running";
    this.preview = { callId: toolCallId, rootId: call.rootId, label, text };
    // Pi repaints direct updates itself, but a nested call has no transcript row.
    if (nested) this.requestRedraw(call.rootId);
  }

  end(id: string): void {
    this.calls.delete(id);
    const preview = this.preview;
    if (!preview || (preview.callId !== id && preview.rootId !== id)) return;
    this.preview = undefined;
    if (preview.rootId !== id) this.requestRedraw(preview.rootId);
  }

  ownsRow(id: string): boolean {
    return this.visiblePreview(id) !== undefined;
  }

  private visiblePreview(id: string): Preview | undefined {
    return this.preview?.rootId === id && this.detailsVisible?.() === false
      ? this.preview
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

  row(context: RowContext, component: Component, theme: Pick<Theme, "fg" | "bg">): Component {
    const { toolCallId, invalidate, outputPad } = context;
    const call = this.calls.get(toolCallId);
    if (!context.executionStarted || !context.isPartial || call?.rootId !== toolCallId) {
      return component;
    }
    call.invalidate = invalidate;
    let cache: { width: number; preview: Preview; lines: readonly string[] } | undefined;
    const box = new Box(0, 0, (line) => theme.bg("toolPendingBg", line));
    box.addChild({
      render: (width) => {
        const preview = this.visiblePreview(toolCallId);
        if (!preview) return [];
        if (cache?.preview !== preview || cache.width !== width) {
          const padding = Math.min(outputPad, Math.max(0, Math.floor((width - 2) / 2)));
          const label = truncateToWidth(theme.fg("success", preview.label), width - padding * 2);
          const { visualLines } = truncateToVisualLines(preview.text, OUTPUT_LINES, width, padding);
          cache = {
            width,
            preview,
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
    const panel = insetComponent(box, PANEL_INSET);
    return {
      render(width) {
        const header = component.render(width);
        const lines = width > 0 ? panel.render(width) : [];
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
