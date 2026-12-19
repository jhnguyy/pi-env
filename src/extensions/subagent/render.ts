/**
 * render.ts — TUI rendering for the subagent tool.
 *
 * renderSubagentCall  — collapsed call view (args preview).
 * renderSubagentResult — collapsed + expanded result view (output, stats, usage).
 */

import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import {
  type KeybindingHints,
  type ToolRenderResultOptions,
  getMarkdownTheme,
} from "@earendil-works/pi-coding-agent";
import { Container, Markdown, Spacer, Text } from "@earendil-works/pi-tui";

import * as Types from "./types";
import * as ToolRender from "../../packages/pi/tool-rendering/tool-render";
import type { TUnsafe } from "typebox";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatPromptPreview(task: string): string {
  return ToolRender.shortDescription(task);
}

function formatTokens(count: number): string {
  if (count < 1000) return count.toString();
  if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

export function formatUsageStats(usage: Types.SubagentDetails["usage"], model?: string): string {
  const parts: string[] = [];
  if (usage.turns) parts.push(`${usage.turns} turn${usage.turns !== 1 ? "s" : ""}`);
  if (usage.input) parts.push(`↑${formatTokens(usage.input)}`);
  if (usage.output) parts.push(`↓${formatTokens(usage.output)}`);
  if (usage.cacheRead) parts.push(`R${formatTokens(usage.cacheRead)}`);
  if (usage.cacheWrite) parts.push(`W${formatTokens(usage.cacheWrite)}`);
  if (usage.cost) parts.push(`$${usage.cost.toFixed(4)}`);
  if (model) parts.push(model);
  return parts.join(" ");
}

// ─── renderCall ───────────────────────────────────────────────────────────────

interface SubagentCallArgs {
  action?: string;
  name?: string;
  task?: string;
  tools?: string[];
  model?: string;
  job_id?: string;
}

export function renderSubagentCall(args: SubagentCallArgs, theme: any, _ctx?: unknown) {
  const preview = formatPromptPreview(args.task ?? "");
  const nameStr = args.name ? `${theme.fg("accent", args.name)} ` : "";
  const tools = args.tools;
  const toolsStr = tools ? `[${tools.join(", ")}]` : "";
  const modelStr = args.model ? ` (${args.model})` : "";
  const actionStr = args.action === "start" ? " start" : "";
  const text =
    theme.fg("toolTitle", theme.bold(`subagent${actionStr} `)) +
    nameStr +
    theme.fg("dim", `${toolsStr}${modelStr}`) +
    "\n  " +
    theme.fg("toolOutput", preview);
  return new Text(text, 0, 0);
}

// ─── renderResult ──────────────────────────────────────────────────────────────

function subagentResultIcon(details: Types.SubagentDetails, theme: any): string {
  if (details.isError) return theme.fg("error", "✗");
  if (details.turnLimitExceeded) return theme.fg("warning", "⚠");
  return theme.fg("success", "✓");
}

function toolCallSummary(details: Types.SubagentDetails): string {
  if (details.toolCallCount <= 0) return "";
  return `${details.toolCallCount} tool call${details.toolCallCount !== 1 ? "s" : ""}`;
}

function expandedSubagentHeader(details: Types.SubagentDetails, icon: string, theme: any): string {
  let header = `${icon} ${theme.fg("toolTitle", theme.bold("subagent"))}`;
  if (details.isError && details.stopReason) {
    header += ` ${theme.fg("error", `[${details.stopReason}]`)}`;
  }
  if (details.turnLimitExceeded) {
    header += ` ${theme.fg("warning", `[turn limit: ${details.maxTurns ?? "configured"}]`)}`;
  }
  return header;
}

function expandedSubagentStats(details: Types.SubagentDetails, tools: string): string[] {
  const parts: string[] = [];
  if (tools) parts.push(tools);
  if (details.modelOverride) parts.push(`model: ${details.modelOverride}`);
  if (details.sessionName) parts.push(`session: ${details.sessionName}`);
  if (details.sessionFile) parts.push(details.sessionFile);
  return parts;
}

function appendExpandedSubagentOutput(
  container: Container,
  details: Types.SubagentDetails,
  theme: any,
): void {
  container.addChild(new Text(theme.fg("muted", "─── Output ───"), 0, 0));
  if (details.isError && details.errorMessage) {
    container.addChild(new Text(theme.fg("error", `Error: ${details.errorMessage}`), 0, 0));
    return;
  }
  if (!details.finalOutput || details.finalOutput === "(no output)") {
    container.addChild(new Text(theme.fg("muted", "(no output)"), 0, 0));
    return;
  }
  container.addChild(new Markdown(details.finalOutput.trim(), 0, 0, getMarkdownTheme()));
}

function renderExpandedSubagentResult(
  details: Types.SubagentDetails,
  icon: string,
  usage: string,
  tools: string,
  theme: any,
): Container {
  const container = new Container();
  container.addChild(new Text(expandedSubagentHeader(details, icon, theme), 0, 0));

  const statParts = expandedSubagentStats(details, tools);
  if (statParts.length > 0) {
    container.addChild(new Text(theme.fg("muted", statParts.join(" · ")), 0, 0));
  }

  container.addChild(new Spacer(1));
  container.addChild(new Text(theme.fg("muted", "─── Task ───"), 0, 0));
  container.addChild(new Text(theme.fg("dim", details.task), 0, 0));
  container.addChild(new Spacer(1));
  appendExpandedSubagentOutput(container, details, theme);

  if (usage) {
    container.addChild(new Spacer(1));
    container.addChild(new Text(theme.fg("dim", usage), 0, 0));
  }
  return container;
}

function renderCollapsedSubagentResult(
  details: Types.SubagentDetails,
  icon: string,
  usage: string,
  tools: string,
  theme: any,
  hints: KeybindingHints,
): Text {
  // The call renderer already shows the truncated task; full output belongs in the expanded view.
  let text = `${icon} ${theme.fg("toolTitle", theme.bold("subagent"))}`;
  if (details.isError) {
    const message = details.errorMessage || details.stopReason || "error";
    text += ` ${theme.fg("error", `[${message}]`)}`;
  }
  if (details.turnLimitExceeded) text += ` ${theme.fg("warning", "[turn limit]")}`;

  const stats: string[] = [];
  if (tools) stats.push(tools);
  if (usage) stats.push(usage);
  if (details.sessionName) stats.push(details.sessionName);
  if (stats.length > 0) text += `\n${theme.fg("dim", stats.join(" · "))}`;
  const hint = ToolRender.toolExpandHint(theme, hints);
  if (hint) text += `\n${hint}`;
  return new Text(text, 0, 0);
}

export function renderSubagentResult(
  result: AgentToolResult<Types.SubagentDetails>,
  { expanded }: Pick<ToolRenderResultOptions, "expanded">,
  theme: any,
  context: Pick<ToolRender.NativeToolRenderContext, keyof KeybindingHints>,
) {
  const details = result.details as Types.SubagentDetails | undefined;
  if (!details) {
    const text = result.content[0];
    return new Text(text?.type === "text" ? text.text : "(no output)", 0, 0);
  }

  const icon = subagentResultIcon(details, theme);
  const usage = formatUsageStats(details.usage, details.model);
  const tools = toolCallSummary(details);
  return expanded
    ? renderExpandedSubagentResult(details, icon, usage, tools, theme)
    : renderCollapsedSubagentResult(details, icon, usage, tools, theme, context);
}

type SubagentRenderContext = Pick<
  ToolRender.NativeToolRenderContext<TUnsafe<SubagentCallArgs>>,
  "args" | keyof KeybindingHints
>;

const JobStatusPresentation: Partial<
  Record<Types.SubagentJobRenderStatus, { readonly color: string; readonly icon: string }>
> = {
  [Types.SubagentJobStatus.Completed]: { color: "success", icon: "✓" },
  [Types.SubagentJobStatus.Failed]: { color: "error", icon: "✗" },
  [Types.SubagentJobStatus.Rejected]: { color: "error", icon: "✗" },
  [Types.SubagentJobStatus.Cancelling]: { color: "warning", icon: "…" },
  [Types.SubagentJobStatus.Cancelled]: { color: "warning", icon: "⚠" },
  [Types.SubagentJobStatus.Interrupted]: { color: "warning", icon: "⚠" },
};

function jobStatusIcon(status: Types.SubagentJobRenderDetails["status"], theme: any): string {
  const presentation = status === undefined ? undefined : JobStatusPresentation[status];
  return presentation ? theme.fg(presentation.color, presentation.icon) : theme.fg("accent", "•");
}

function appendJobStats(parts: string[], details: Types.SubagentJobRenderDetails): void {
  if (details.toolCallCount) {
    parts.push(`${details.toolCallCount} tool call${details.toolCallCount === 1 ? "" : "s"}`);
  }
  if (details.usage) {
    const usage = formatUsageStats(details.usage, details.model);
    if (usage) parts.push(usage);
  }
  if (details.sessionName) parts.push(details.sessionName);
  if (details.sessionFile) parts.push(details.sessionFile);
  if (details.resultTruncated) parts.push("result truncated");
}

/** Keep accepted background starts out of the tool summary. Their live state appears below the editor. */
export function renderSubagentStartResult(
  result: AgentToolResult<Types.SubagentJobRenderDetails>,
  _options: Pick<ToolRenderResultOptions, "expanded">,
  theme: any,
) {
  const details = result.details;
  if (
    details?.status === Types.SubagentJobStatus.Queued ||
    details?.status === Types.SubagentJobStatus.Running
  ) {
    return new Container();
  }

  const status = details?.status;
  let text = theme.fg("toolTitle", theme.bold("subagent start"));
  if (details?.name) text += ` ${theme.fg("accent", details.name)}`;
  if (status) text += ` ${theme.fg("error", `[${status}]`)}`;
  const output = ToolRender.toolResultText(result);
  if (output) text += `\n${theme.fg("error", output)}`;
  return new Text(text, 0, 0);
}

export function renderSubagentJobCall(
  args: { action?: string; job_id?: string },
  theme: any,
  jobName?: string,
) {
  const action = args.action ?? "status";
  const title = `${theme.fg("toolTitle", theme.bold("subagent"))} ${theme.fg("accent", action)}`;
  if (action === "wait" && jobName && args.job_id) {
    return new Text(
      `${title} ${theme.fg("accent", jobName)}\n  ${theme.fg("muted", `job ${args.job_id}`)}`,
      0,
      0,
    );
  }
  const jobId = args.job_id ? ` ${theme.fg("dim", args.job_id)}` : "";
  return new Text(`${title}${jobId}`, 0, 0);
}

/** Render async job inspection compactly while preserving full content on expansion. */
export function renderSubagentJobResult(
  result: AgentToolResult<Types.SubagentJobRenderDetails>,
  { expanded }: Pick<ToolRenderResultOptions, "expanded">,
  theme: any,
  context: Pick<ToolRender.NativeToolRenderContext, keyof KeybindingHints>,
) {
  const details = result.details ?? {};
  const status = details.status;
  let header = `${jobStatusIcon(status, theme)} ${theme.fg("toolTitle", theme.bold("subagent"))}`;
  if (details.name) header += ` ${theme.fg("accent", details.name)}`;
  if (status) header += ` ${theme.fg("muted", `[${status}]`)}`;
  if (details.jobId) header += ` ${theme.fg("dim", details.jobId)}`;
  if (details.count !== undefined) header += ` ${theme.fg("dim", `${details.count} jobs`)}`;

  const statParts: string[] = [];
  appendJobStats(statParts, details);
  const output = ToolRender.toolResultText(result);

  if (!expanded) {
    let text = header;
    if (details.errorMessage) {
      text += `\n${theme.fg("error", `Error: ${ToolRender.shortDescription(details.errorMessage)}`)}`;
    }
    if (details.task) text += `\n${theme.fg("toolOutput", formatPromptPreview(details.task))}`;
    if (statParts.length > 0) text += `\n${theme.fg("dim", statParts.join(" · "))}`;
    const hint = ToolRender.toolExpandHint(theme, context);
    if (hint) text += `\n${hint}`;
    return new Text(text, 0, 0);
  }

  const container = new Container();
  container.addChild(new Text(header, 0, 0));
  if (statParts.length > 0) {
    container.addChild(new Text(theme.fg("muted", statParts.join(" · ")), 0, 0));
  }
  if (details.task) {
    container.addChild(new Spacer(1));
    container.addChild(new Text(theme.fg("muted", "─── Task ───"), 0, 0));
    container.addChild(new Text(theme.fg("dim", details.task), 0, 0));
  }
  if (output) {
    container.addChild(new Spacer(1));
    container.addChild(new Text(theme.fg("muted", "─── Output ───"), 0, 0));
    container.addChild(new Markdown(output.trim(), 0, 0, getMarkdownTheme()));
  }
  return container;
}

const JOB_ACTIONS = new Set(["status", "wait", "cancel", "list", "usage", "result"]);

export function renderSubagentToolCall(
  args: SubagentCallArgs,
  theme: any,
  context?: unknown,
  jobName?: string,
) {
  return JOB_ACTIONS.has(args.action ?? "")
    ? renderSubagentJobCall(args, theme, jobName)
    : renderSubagentCall(args, theme, context);
}

export function renderSubagentToolResult(
  result: AgentToolResult<Types.SubagentDetails | Types.SubagentJobRenderDetails>,
  options: Pick<ToolRenderResultOptions, "expanded">,
  theme: any,
  context: SubagentRenderContext,
) {
  const action = context.args?.action ?? "run";
  if (action === "start") {
    return renderSubagentStartResult(result, options, theme);
  }
  if (JOB_ACTIONS.has(action)) {
    return renderSubagentJobResult(result, options, theme, context);
  }
  return renderSubagentResult(
    result as AgentToolResult<Types.SubagentDetails>,
    options,
    theme,
    context,
  );
}
