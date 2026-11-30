import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { bindActivityTranscript } from "./transcript/activity-view";
import { bindLiveToolTail } from "./transcript/live-tool-tail";
import { bindSessionStatus } from "./status/session";
import { compactToolRows } from "./transcript/tool-rows";
import { bindToolSummaryGroups } from "./transcript/tool-summary-groups";

export default function (
  pi: Pick<ExtensionAPI, "on" | "registerToolRenderer" | "getSettings">,
): void {
  const live = bindLiveToolTail(pi);
  const groups = bindToolSummaryGroups(pi, {
    projecting: bindActivityTranscript(pi),
    separateRow: (id) => live.ownsRow(id),
  });
  pi.registerToolRenderer((name, next) => compactToolRows(name, next, groups, live));
  bindSessionStatus(pi);
}
