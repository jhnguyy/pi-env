import { resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installBroker } from "../../packages/onepassword/broker";
import { resolveNodeCommand } from "../../packages/process/platform";
import { bindActivityTranscript } from "../../packages/pi/transcript/activity-view";
import { bindLiveToolTail } from "../../packages/pi/transcript/live-tool-tail";
import { bindSessionView } from "../../packages/pi/transcript/session-view";
import { bindSessionStatus } from "../../packages/pi/session-status/session";
import { compactToolRows } from "../../packages/pi/transcript/tool-rows";
import { bindToolSummaryGroups } from "../../packages/pi/transcript/tool-summary-groups";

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
  installBroker({ node: resolveNodeCommand(), client: resolve(__dirname, "op-client.js") });
}
