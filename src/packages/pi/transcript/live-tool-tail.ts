import type {
  ExtensionAPI,
  Theme,
  ToolExecutionStartEvent,
  ToolExecutionUpdateEvent,
} from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { isObject } from "../../values/object";
import {
  displayToolTextLines,
  shortDescription,
  type NativeToolRenderContext,
} from "../tool-rendering/tool-render";
import { codemodeCalls } from "./codemode-calls";
import { LivePanel, type PanelPreview } from "./live-panel";
import { PANEL_INSET, insetComponent } from "./panel";
import { statusMarker } from "./row";
import type { SessionView } from "./session-view";

const INLINE_OUTPUT_LINES = 10;
const SOURCE_LIMIT = 4096;
const BLOCK_LIMIT = 32;

type RunningCall = { rootId: string; invalidate?: () => void; status?: ToolPreview };
type ToolPreview = PanelPreview & { source: string };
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

function codemodeStatus(source: string, result: unknown): ToolPreview | undefined {
  if (!isObject(result)) return;
  const lines = codemodeCalls(result.details).flatMap(({ status, name }) => {
    const toolName = shortDescription(name, { oneLine: true });
    return toolName ? [`${statusMarker(status)} ${toolName}`] : [];
  });
  if (lines.length)
    return { source, label: "Running · Codemode", text: lines.join("\n"), maxRows: 10 };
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
    if (call.rootId === toolCallId && toolName === "codemode") {
      call.status = codemodeStatus(toolCallId, partialResult);
    }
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
    const status = this.calls.get(id)?.status;
    if (status) return status;
    let latest: ToolPreview | undefined;
    for (const preview of this.previews.get(id)?.values() ?? []) latest = preview;
    return latest;
  }

  private visiblePreview(id: string): ToolPreview | undefined {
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
    const preview = new LivePanel(theme, () => INLINE_OUTPUT_LINES + 1);
    const panel = insetComponent(preview, PANEL_INSET);
    const paintPanel = (width: number) => {
      preview.set(this.visiblePreview(toolCallId), outputPad);
      return panel.render(width);
    };
    return {
      render(width) {
        const header = component.render(width);
        const lines = showInline() ? paintPanel(width) : [];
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
