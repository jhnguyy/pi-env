import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";

const ROOT_GUTTER = "   ";

export function disclosureMarker(expanded: boolean): string {
  return expanded ? "▾" : "▸";
}

const statusStyle = {
  running: ["warning", "…"],
  ok: ["success", "✓"],
  error: ["error", "✗"],
  cancelled: ["muted", "⊘"],
} as const;

export function statusMarker(status: keyof typeof statusStyle): string {
  return statusStyle[status][1];
}

interface Row {
  status: keyof typeof statusStyle;
  name: string;
  args: string;
  durationMs?: number;
  expanded?: boolean;
}

function durationText(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 3_600_000) return `${(ms / 60_000).toFixed(1)} m`;
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

function rowLine(
  row: Row,
  branch: string | undefined,
  width: number,
  theme: Theme,
  inset: number,
): string {
  const tree = branch ?? ROOT_GUTTER;
  const [role, icon] = statusStyle[row.status];
  const timeWidth = 9;
  const timeStart = width - timeWidth;
  const nameStart = tree.length + 2;
  const compact = timeStart - nameStart < 2;
  const prefix =
    row.expanded !== undefined
      ? theme.fg("accent", disclosureMarker(row.expanded).padEnd(tree.length))
      : branch === undefined
        ? ROOT_GUTTER
        : theme.fg("muted", compact ? branch.trimStart() : branch);
  const heading = `${prefix}${theme.fg(role, icon)} `;
  if (compact) {
    return truncateToWidth(`${heading}${theme.fg("toolTitle", row.name)}`, width, "…");
  }
  // Align short names, but let longer ones borrow preview space without pushing it offscreen.
  const previewColumn = 17 - inset;
  const maxNameEnd = Math.max(previewColumn, Math.min(32 - inset, timeStart - 1 - 12));
  const argsStart = Math.min(
    maxNameEnd,
    Math.max(previewColumn, nameStart + visibleWidth(row.name) + 1),
  );
  const argsWidth = timeStart - argsStart - 1;
  const nameEnd = argsWidth > 0 ? argsStart : timeStart;
  const name = truncateToWidth(row.name, nameEnd - nameStart - 1, "…", true);
  const args = argsWidth > 0 ? ` ${truncateToWidth(row.args, argsWidth, "…", true)}` : "";
  const duration = truncateToWidth(durationText(row.durationMs), timeWidth, "…").padStart(
    timeWidth,
  );
  return `${heading}${theme.fg("toolTitle", name)}${args} ${theme.fg("dim", duration)}`;
}

export function summaryRow(
  row: () => Row,
  branch: string | undefined,
  outputPad: number,
  theme: Theme,
  inset = 0,
): Component {
  return {
    render(width) {
      const pad = Math.min(outputPad, Math.max(0, Math.floor((width - 1) / 2)));
      return [" ".repeat(pad) + rowLine(row(), branch, width - 2 * pad, theme, inset)];
    },
    invalidate() {},
  };
}
