import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type {
  KeybindingHints,
  ToolDefinition,
  ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import {
  Text,
  replaceControlCharacters,
  stripTerminalSequences,
  truncateToWidth,
  type Component,
} from "@earendil-works/pi-tui";
import type { TSchema } from "typebox";

const DEFAULT_SHORT_DESCRIPTION_LIMIT = 70;

export interface ToolRenderTheme {
  fg(color: string, text: string): string;
  bold?(text: string): string;
}

// Pi 1.5 exposes this context through ToolDefinition, but does not re-export its name.
export type NativeToolRenderContext<Schema extends TSchema = TSchema> = Parameters<
  NonNullable<ToolDefinition<Schema>["renderResult"]>
>[3];

export type ToolResultRenderContext = Pick<
  NativeToolRenderContext,
  "isError" | keyof KeybindingHints
>;

export interface ShortDescriptionOptions {
  readonly limit?: number;
  readonly oneLine?: boolean;
}

/** Create a compact description without changing the source used by expanded views. */
export function shortDescription(source: string, options: ShortDescriptionOptions = {}): string {
  const limit = options.limit ?? DEFAULT_SHORT_DESCRIPTION_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new RangeError("The short-description limit must be a non-negative safe integer.");
  }
  const plain = stripTerminalSequences(source);
  const text = options.oneLine
    ? replaceControlCharacters(plain).replace(/\s+/gu, " ").trim()
    : plain;
  const characters = [...text];
  return characters.length > limit ? `${characters.slice(0, limit).join("")}...` : text;
}

/** A compact text component that truncates ANSI text at the current viewport width. */
export class WidthBoundedText implements Component {
  constructor(readonly text: string) {}

  render(width: number): string[] {
    return this.text.split("\n").map((line) => truncateToWidth(line, width));
  }

  invalidate(): void {}
}

export function toolExpandHint(
  theme: ToolRenderTheme,
  hints: KeybindingHints,
  description = "to expand",
): string {
  if (!hints.keyText("app.tools.expand")) return "";
  return `${theme.fg("muted", "(")}${hints.keyHint("app.tools.expand", description)}${theme.fg("muted", ")")}`;
}

export type PublicPiToolDefinition<
  Schema extends TSchema = TSchema,
  Details = unknown,
  State = any,
> = ToolDefinition<Schema, Details, State> &
  Required<Pick<ToolDefinition<Schema, Details, State>, "renderCall" | "renderResult">>;

export interface PublicPiToolHost {
  registerTool(tool: any): void;
}

/** Preserve schema inference while requiring the complete public Pi rendering contract. */
export function definePublicTool<Schema extends TSchema, Details = unknown, State = any>(
  tool: PublicPiToolDefinition<Schema, Details, State>,
): PublicPiToolDefinition<Schema, Details, State> {
  return tool;
}

/** Register a model-facing Pi tool only when it owns compact and expanded rendering. */
export function registerPublicTool<Schema extends TSchema, Details = unknown, State = any>(
  pi: PublicPiToolHost,
  tool: PublicPiToolDefinition<Schema, Details, State>,
): PublicPiToolDefinition<Schema, Details, State> {
  pi.registerTool(tool);
  return tool;
}

export function displayToolTextLines(text: string): string[] {
  return stripTerminalSequences(text)
    .replace(/\r/g, "")
    .replace(/\t/g, "   ")
    .split("\n")
    .map(replaceControlCharacters);
}

export function toolResultText(result: AgentToolResult<unknown>): string {
  return result.content
    .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

function bold(theme: ToolRenderTheme, text: string): string {
  return theme.bold ? theme.bold(text) : text;
}

export function renderCompactToolCall(
  name: string,
  summary: string | undefined,
  theme: ToolRenderTheme,
): Component {
  const header = theme.fg("toolTitle", bold(theme, name));
  const compact = summary ? shortDescription(summary, { oneLine: true }) : "";
  return new WidthBoundedText(compact ? `${header} ${theme.fg("muted", compact)}` : header);
}

// The renderer callback crosses independently bundled extensions; the symbol identifies its capability.
const toolCallSummary = Symbol.for("pi-env.tool-call-summary");

export function compactToolCallRenderer<Args>(
  name: string,
  summarize: (args: Args) => string | undefined,
): (args: Args, theme: ToolRenderTheme) => Component {
  return Object.assign(
    (args: Args, theme: ToolRenderTheme) => renderCompactToolCall(name, summarize(args), theme),
    { [toolCallSummary]: summarize },
  );
}

export function readToolCallSummary(renderer: unknown, args: unknown): string | undefined {
  if (typeof renderer !== "function" || !(toolCallSummary in renderer)) return undefined;
  const summarize = renderer[toolCallSummary];
  if (typeof summarize !== "function") return undefined;
  try {
    const summary: unknown = summarize(args);
    return typeof summary === "string" ? summary : undefined;
  } catch {
    // Streamed argument objects can be incomplete before the tool schema validates them.
    return undefined;
  }
}

/** Default text-result renderer for public tools without a domain-specific result view. */
export function renderTextToolResult(
  name: string,
  result: AgentToolResult<unknown>,
  options: ToolRenderResultOptions,
  theme: ToolRenderTheme,
  context: ToolResultRenderContext,
): Component {
  const text = toolResultText(result);
  const failed = context.isError;
  const icon = theme.fg(failed ? "error" : "success", failed ? "✗" : "✓");
  const header = `${icon} ${theme.fg("toolTitle", bold(theme, name))}`;
  if (options.expanded) {
    return new Text(`${header}${text ? `\n${text}` : ""}`, 0, 0);
  }
  const summary = shortDescription(text || (failed ? "error" : "complete"), { oneLine: true });
  const hint = toolExpandHint(theme, context);
  return new WidthBoundedText(
    `${header}\n  ${theme.fg(failed ? "error" : "toolOutput", summary)}${hint ? `\n${hint}` : ""}`,
  );
}
