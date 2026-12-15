import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ToolRenderResultOptions } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import {
  compactToolCallRenderer,
  renderTextToolResult,
  type ToolRenderTheme,
  type ToolResultRenderContext,
} from "../../packages/pi/tool-rendering/tool-render";
import type { PrReviewParams } from "./schema";

export const renderReviewCall = compactToolCallRenderer<PrReviewParams>("review-tool", (args) =>
  [args.command, args.action, args.url].filter(Boolean).join(" "),
);

export function renderReviewResult(
  result: AgentToolResult<Record<string, unknown>>,
  options: ToolRenderResultOptions,
  theme: ToolRenderTheme,
  context: ToolResultRenderContext,
): Component {
  return renderTextToolResult("review-tool", result, options, theme, context);
}
