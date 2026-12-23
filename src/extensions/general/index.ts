import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { bindActivityTranscript } from "../../packages/pi/transcript/activity-view";
import { bindLiveToolTail } from "../../packages/pi/transcript/live-tool-tail";
import { bindSessionView } from "../../packages/pi/transcript/session-view";
import { bindSessionStatus } from "../../packages/pi/session-status/session";
import { compactToolRows } from "../../packages/pi/transcript/tool-rows";
import { bindToolSummaryGroups } from "../../packages/pi/transcript/tool-summary-groups";
import { bindOnePasswordBroker } from "./onepassword-broker";
import { bindSystemGuidance } from "./system-guidance";
import { bindTmuxWindowNaming } from "./tmux-window-naming";

export default function (
  pi: Pick<ExtensionAPI, "on" | "registerToolRenderer" | "getSettings" | "exec" | "getSessionName">,
): void {
  const view = bindSessionView(pi);
  const live = bindLiveToolTail(pi, view);
  const groups = bindToolSummaryGroups(pi, view, {
    projecting: bindActivityTranscript(pi, view, live),
    separateRow: (id) => live.ownsRow(id),
  });
  pi.registerToolRenderer((name, next) => compactToolRows(name, next, groups, live));
  bindSessionStatus(pi);
  bindSystemGuidance(pi);
  bindTmuxWindowNaming(pi);
  bindOnePasswordBroker(pi);
}
