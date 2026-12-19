/**
 * git-workflow extension — registers git and GitHub PR workflow commands and tools.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerCleanupCommand } from "./cleanup";
import { registerCloseout } from "./closeout";

type GitWorkflowRegistrationApi = Pick<ExtensionAPI, "exec" | "registerCommand" | "registerTool">;

export function registerGitWorkflow(pi: GitWorkflowRegistrationApi): void {
  registerCleanupCommand(pi);
  registerCloseout(pi);
}

export default function initGitWorkflow(pi: ExtensionAPI): void {
  registerGitWorkflow(pi);
}
