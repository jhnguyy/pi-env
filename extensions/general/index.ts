import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { bindActivityTranscript } from "./transcript/activity-view";
import { bindLiveToolTail } from "./transcript/live-tool-tail";
import { bindSessionView } from "./transcript/session-view";
import { bindSessionStatus } from "./status/session";
import { compactToolRows } from "./transcript/tool-rows";
import { bindToolSummaryGroups } from "./transcript/tool-summary-groups";

export default function (
  pi: Pick<ExtensionAPI, "on" | "registerToolRenderer" | "getSettings">,
): void {
  const view = bindSessionView(pi);
  const live = bindLiveToolTail(pi, view);
  const groups = bindToolSummaryGroups(pi, view, {
    projecting: bindActivityTranscript(pi, view, live),
    separateRow: (id) => live.ownsRow(id),
  });
  pi.registerToolRenderer((name, next) => compactToolRows(name, next, groups, live));
  bindSessionStatus(pi);
}
