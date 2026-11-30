import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Settings = ReturnType<ExtensionAPI["getSettings"]>;

/** Display state that transcript renderers read while painting. */
export interface SessionView {
  readonly interactive: boolean;
  toolsExpanded(): boolean;
  settings(): Settings;
}

/**
 * Pi can repaint retained rows after it invalidates a session's pi and ctx, so the
 * view keeps the values seen at shutdown instead of reading through stale handles.
 * Bind it before its consumers so their session_start handlers see the new session.
 */
export function bindSessionView(pi: Pick<ExtensionAPI, "on" | "getSettings">): SessionView {
  let interactive = false;
  let toolsExpanded = () => false;
  let settings = () => pi.getSettings();
  pi.on("session_start", (_event, ctx) => {
    interactive = ctx.mode === "tui";
    toolsExpanded = interactive ? () => ctx.ui.getToolsExpanded() : () => false;
    settings = () => pi.getSettings();
  });
  pi.on("session_shutdown", () => {
    const expanded = toolsExpanded();
    const snapshot = settings();
    toolsExpanded = () => expanded;
    settings = () => snapshot;
  });
  return {
    get interactive() {
      return interactive;
    },
    toolsExpanded: () => toolsExpanded(),
    settings: () => settings(),
  };
}
