import { formatSize, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { registerContractTool } from "../../packages/pi/tool-adapter/register-contract-tool";
import { txt } from "../../packages/tool-contract/result";
import { toolExpandHint, toolResultText } from "../../packages/pi/tool-rendering/tool-render";
import { createWebFetchContract, WebFetchMode, type WebFetchResult } from "./contract";
import { registerWebSearch } from "./search";

const webFetchPreviewMaxLines = 12;
const webFetchPreviewMaxCharacters = 1200;

function webFetchPreview(text: string): { text: string; truncated: boolean } {
  const lines = text.split("\n", webFetchPreviewMaxLines + 1);
  const lineLimited = lines.slice(0, webFetchPreviewMaxLines).join("\n");
  let characterLimited = "";
  let characterCount = 0;
  let characterTruncated = false;
  for (const character of lineLimited) {
    if (characterCount >= webFetchPreviewMaxCharacters) {
      characterTruncated = true;
      break;
    }
    characterLimited += character;
    characterCount += 1;
  }
  return {
    text: characterLimited.trimEnd(),
    truncated: lines.length > webFetchPreviewMaxLines || characterTruncated,
  };
}

export default function webContext(pi: ExtensionAPI) {
  registerWebSearch(pi);

  registerContractTool(pi, {
    contract: createWebFetchContract((url, init) => globalThis.fetch(url, init)),
    onError(error, { url }) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: [txt(`Could not fetch URL: ${message}`)],
        details: {
          text: "",
          url,
          status: 0,
          contentType: null,
          truncated: false,
          mode: WebFetchMode.Text,
          rawBytes: 0,
          outputBytes: 0,
          error: message,
        },
        isError: true,
      };
    },
    piOptions: {
      exposure: "deferred",
      namespace: { name: "pi-env", description: "Local analysis, session, web, and issue tools" },
      renderCall(args, theme) {
        const url = args.url ? ` ${theme.fg("accent", args.url)}` : "";
        return new Text(`${theme.fg("toolTitle", theme.bold("web_fetch"))}${url}`, 0, 0);
      },
      renderResult(result, { expanded }, theme, context) {
        const output = toolResultText(result);
        if (expanded) return new Text(output || "(no output)", 0, 0);

        const details = result.details as (WebFetchResult & { error?: string }) | undefined;
        const expandHint = toolExpandHint(theme, context);
        const hintLine = expandHint ? `\n${expandHint}` : "";
        if (!details)
          return new Text(`${theme.fg("muted", "Web fetch complete")}${hintLine}`, 0, 0);
        if (details.error)
          return new Text(`${theme.fg("error", `✗ ${details.error}`)}${hintLine}`, 0, 0);

        const contentType = details.contentType?.split(";", 1)[0] ?? "unknown";
        const statusColor = details.status >= 400 ? "warning" : "success";
        const icon = details.status >= 400 ? "⚠" : "✓";
        let summary = `${theme.fg(statusColor, icon)} ${theme.fg("muted", `HTTP ${details.status} · ${details.mode} · ${contentType} · ${formatSize(details.outputBytes)}`)}`;
        if (details.truncated) summary += ` ${theme.fg("warning", "[truncated]")}`;

        const preview = webFetchPreview(details.text);
        const lines = [summary];
        if (preview.text) lines.push(theme.fg("toolOutput", preview.text));
        if (preview.truncated) lines.push(theme.fg("muted", "... output preview truncated"));
        if (expandHint) lines.push(expandHint);
        return new Text(lines.join("\n"), 0, 0);
      },
    },
  });
}
