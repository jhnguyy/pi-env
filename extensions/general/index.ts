import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { bindActivityTranscript } from "./activity-transcript";
import { bindLiveToolTail } from "./live-tool-tail";
import { bindSessionStatus } from "./session-status";
import { compactToolRows } from "./tool-rows";
import { bindToolSummaryGroups } from "./tool-summary-groups";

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
