import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as ChildContext from "../../packages/pi/child-context/child-context";
import { registerContractTool } from "../../packages/pi/tool-adapter/register-contract-tool";
import {
  createReviewContract,
  reviewFailure,
  REVIEW_UNTRUSTED_GUIDANCE,
  type PrReviewParams,
} from "./contract";
import { createNativeReviewBackend } from "./native-backend";
import { renderReviewCall, renderReviewResult } from "./render";

export default function reviewExtension(pi: ExtensionAPI) {
  if (ChildContext.getChildContext()) return;
  const contract = createReviewContract(createNativeReviewBackend(pi.exec.bind(pi)));
  registerContractTool(pi, {
    contract,
    onError: reviewFailure,
    piOptions: {
      promptSnippet: "Read pull request context and feedback",
      promptGuidelines: [REVIEW_UNTRUSTED_GUIDANCE],
      renderCall: renderReviewCall,
      renderResult: renderReviewResult,
    },
  });
  pi.registerCommand("review", {
    description: "Read pull request context. Usage: /review pr get [url]",
    handler: async (args, ctx) => {
      const [subject, action, url, ...extra] = args.trim().split(/\s+/);
      if (subject !== "pr" || action !== "get" || extra.length > 0) {
        ctx.ui.notify("Usage: /review pr get [url]", "warning");
        return;
      }
      const params: PrReviewParams = { command: "pr", action: "get", url };
      const result = await contract
        .execute(params, { cwd: ctx.cwd, signal: ctx.signal })
        .catch((cause: unknown) => reviewFailure(cause, params));
      const first = result.content[0];
      if (first.type === "text") ctx.ui.notify(first.text, result.isError ? "error" : "info");
    },
  });
}
