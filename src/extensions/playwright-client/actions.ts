import type { BrowserClient, ControlState, LocatorParams, WaitParams } from "./browser";

export const BROWSER_ACTIONS = [
  "back",
  "click",
  "control",
  "download",
  "forward",
  "history",
  "navigate",
  "newPage",
  "pages",
  "reload",
  "screenshot",
  "snapshot",
  "status",
  "targets",
  "type",
  "wait",
] as const;

export type BrowserAction = (typeof BROWSER_ACTIONS)[number];
export type TypeMode = "fill" | "type";

export type BrowserArgs = LocatorParams &
  WaitParams & {
    state?: ControlState;
    pageId?: string;
    pageTitle?: string;
    pageUrl?: string;
    fullPage?: boolean;
    value?: string;
    mode?: TypeMode;
    limit?: number;
  };

type ResultContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface BrowserActionResult {
  text: string;
  details: unknown;
  content?: ResultContent[];
}

type BrowserActionHandler = (ctx: BrowserActionContext) => Promise<BrowserActionPayload>;

interface BrowserActionContext {
  browser: BrowserClient;
  action: BrowserAction;
  target?: string;
  args: BrowserArgs;
}

type Details = Record<string, unknown>;

interface BrowserActionPayload {
  target?: string;
  title?: string;
  url?: string;
  summary?: string;
  text?: string;
  details?: Details;
  content?: ResultContent[];
}

const TARGETED_ACTIONS = {
  back: async ({ browser, action, target }) =>
    pagePayload(action, await browser.back(requireTarget(action, target))),
  click: async ({ browser, action, target, args }) => {
    const result = await browser.click(requireTarget(action, target), args);
    return pagePayload(action, result, {
      summary: `clicked: ${result.locator}`,
      details: { locator: result.locator },
    });
  },
  download: async ({ browser, action, target, args }) => {
    const result = await browser.download(requireTarget(action, target), args);
    return pagePayload(action, result, {
      summary: `download: ${result.path}`,
      details: {
        locator: result.locator,
        path: result.path,
        suggestedFilename: result.suggestedFilename,
      },
    });
  },
  forward: async ({ browser, action, target }) =>
    pagePayload(action, await browser.forward(requireTarget(action, target))),
  navigate: async ({ browser, action, target, args }) => {
    if (!args.url) throw new Error("browser action=navigate requires args.url");
    const result = await browser.navigate(requireTarget(action, target), args.url);
    return pagePayload(action, result, { summary: "navigated" });
  },
  newPage: async ({ browser, action, target }) => {
    const result = await browser.newPage(requireTarget(action, target));
    return pagePayload(action, result, {
      summary: `newPage: ${result.id}`,
      details: { id: result.id },
    });
  },
  pages: async ({ browser, action, target, args }) => {
    const targetName = requireTarget(action, target);
    if (args.pageId || args.pageTitle || args.pageUrl) {
      const page = await browser.selectPage(targetName, {
        pageId: args.pageId,
        title: args.pageTitle,
        url: args.pageUrl,
      });
      return {
        text: formatPages([page]),
        details: { target: targetName, pages: [page], selected: page },
      };
    }
    const pages = await browser.listPages(targetName);
    return { text: formatPages(pages), details: { target: targetName, pages, selected: null } };
  },
  reload: async ({ browser, action, target }) =>
    pagePayload(action, await browser.reload(requireTarget(action, target))),
  screenshot: async ({ browser, action, target, args }) => {
    const shot = await browser.screenshot(requireTarget(action, target), Boolean(args.fullPage));
    return pagePayload(action, shot, {
      summary: `screenshot: ${shot.path}`,
      details: { path: shot.path, mimeType: shot.mimeType },
      content: [{ type: "image", data: shot.data, mimeType: shot.mimeType }],
    });
  },
  snapshot: async ({ browser, action, target }) => {
    const targetName = requireTarget(action, target);
    return { text: await browser.snapshot(targetName), details: { target: targetName } };
  },
  status: async ({ browser, action, target }) => {
    const targetName = requireTarget(action, target);
    return {
      text: await browser.status(targetName),
      details: { target: targetName, controlState: browser.getControlState() },
    };
  },
  type: async ({ browser, action, target, args }) => {
    if (args.value === undefined) throw new Error("browser action=type requires args.value");
    const hasLocator = Boolean(
      args.role || args.text || args.label || args.placeholder || args.testId || args.selector,
    );
    const mode = args.mode ?? (hasLocator ? "fill" : "type");
    const result = await browser.type(requireTarget(action, target), args, args.value, mode);
    return pagePayload(action, result, {
      summary: `${result.mode}: ${result.locator}`,
      details: { locator: result.locator, mode: result.mode },
    });
  },
  wait: async ({ browser, action, target, args }) => {
    const result = await browser.wait(requireTarget(action, target), args);
    return pagePayload(action, result, {
      summary: `waited: ${result.waitedFor}`,
      details: { waitedFor: result.waitedFor },
    });
  },
} satisfies Partial<Record<BrowserAction, BrowserActionHandler>>;

const ACTION_HANDLERS = {
  back: TARGETED_ACTIONS.back,
  click: TARGETED_ACTIONS.click,
  download: TARGETED_ACTIONS.download,
  forward: TARGETED_ACTIONS.forward,
  navigate: TARGETED_ACTIONS.navigate,
  newPage: TARGETED_ACTIONS.newPage,
  pages: TARGETED_ACTIONS.pages,
  reload: TARGETED_ACTIONS.reload,
  screenshot: TARGETED_ACTIONS.screenshot,
  snapshot: TARGETED_ACTIONS.snapshot,
  status: TARGETED_ACTIONS.status,
  type: TARGETED_ACTIONS.type,
  wait: TARGETED_ACTIONS.wait,
  control: async ({ browser, args }) => {
    if (!args.state) throw new Error("browser action=control requires args.state");
    browser.setControlState(args.state);
    return { text: `Browser control state: ${args.state}`, details: { state: args.state } };
  },
  history: async ({ browser, args }) => {
    const entries = browser.getHistory(args.limit);
    return { text: formatHistory(entries), details: { history: entries } };
  },
  targets: async ({ browser }) => {
    const targets = browser.listTargets();
    return { text: formatTargets(targets), details: { targets } };
  },
} satisfies Record<BrowserAction, BrowserActionHandler>;

export async function executeBrowserAction(
  browser: BrowserClient,
  action: BrowserAction,
  target: string | undefined,
  args: BrowserArgs,
): Promise<BrowserActionResult> {
  try {
    const payload = await ACTION_HANDLERS[action]({ browser, action, target, args });
    return renderActionResult(action, payload);
  } catch (error) {
    await browser.cleanupAfterError(target, error);
    throw error;
  }
}

function pagePayload(
  action: BrowserAction,
  result: { title: string; url: string; target: string },
  extras: { summary?: string; details?: Details; content?: ResultContent[] } = {},
): BrowserActionPayload {
  return {
    target: result.target,
    title: result.title,
    url: result.url,
    summary: extras.summary ?? action,
    details: { ...result, ...extras.details },
    content: extras.content,
  };
}

function renderActionResult(
  action: BrowserAction,
  payload: BrowserActionPayload,
): BrowserActionResult {
  const details = { action, ...payload.details };
  if (payload.text !== undefined) return { text: payload.text, details, content: payload.content };
  return {
    text: [
      payload.target ? `target: ${payload.target}` : "",
      payload.summary ?? action,
      payload.title !== undefined ? payload.title || "(untitled)" : "",
      payload.url ?? "",
    ]
      .filter(Boolean)
      .join("\n"),
    details,
    content: payload.content,
  };
}

function requireTarget(action: string, target: string | undefined): string {
  if (!target)
    throw new Error(
      `browser action=${action} requires target. Use action=targets to list configured targets.`,
    );
  return target;
}

export function formatTargets(
  targets: Array<{
    name: string;
    host: string;
    port: number;
    protocol: string;
    path: string;
    cdpUrl: string;
    description?: string;
  }>,
): string {
  if (targets.length === 0) return "No browser targets configured.";
  return targets
    .map((target) =>
      [
        `- ${target.name}: ${target.cdpUrl}`,
        `  host=${target.host} port=${target.port} protocol=${target.protocol}${target.path ? ` path=${target.path}` : ""}`,
        target.description ? `  ${target.description}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n");
}

function formatPages(
  pages: Array<{ id: string; title: string; url: string; active: boolean }>,
): string {
  if (pages.length === 0) return "No browser pages.";
  return pages
    .map(
      (page) =>
        `${page.active ? "*" : "-"} ${page.id}: ${page.title || "(untitled)"}\n  ${page.url}`,
    )
    .join("\n");
}

function formatHistory(
  entries: Array<{
    timestamp: string;
    action: string;
    target?: string;
    pageTitle?: string;
    pageUrl?: string;
    result?: string;
    error?: string;
  }>,
): string {
  if (entries.length === 0) return "No browser action history.";
  return entries
    .map((entry) =>
      [
        `- ${entry.timestamp} action=${entry.action}${entry.target ? ` target=${entry.target}` : ""}`,
        entry.pageTitle || entry.pageUrl
          ? `  page: ${entry.pageTitle || "(untitled)"} — ${entry.pageUrl || ""}`
          : "",
        entry.result ? `  result: ${entry.result}` : "",
        entry.error ? `  error: ${entry.error}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n");
}

// oxlint-disable-next-line eslint/complexity -- Preserve existing control flow in the source move.
export function formatActionSummary(
  action: string,
  args: Record<string, unknown> | undefined,
): string {
  if (!args) return "";
  if ((action === "navigate" || action === "wait") && args.url) return String(args.url);
  if (action === "control" && args.state) return String(args.state);
  if (action === "pages") {
    if (args.pageId) return `page=${String(args.pageId)}`;
    if (args.pageTitle) return `title~=${String(args.pageTitle)}`;
    if (args.pageUrl) return `url~=${String(args.pageUrl)}`;
  }
  if (action === "type" && args.value) return formatLocatorArgs(args);
  if (action === "click" || action === "download") return formatLocatorArgs(args);
  return "";
}

function formatLocatorArgs(args: Record<string, unknown>): string {
  for (const key of ["role", "text", "label", "placeholder", "testId", "selector"] as const) {
    const value = args[key];
    if (value) return `${key}=${String(value)}`;
  }
  return "focused element";
}

// oxlint-disable-next-line eslint/complexity -- Preserve existing control flow in the source move.
export function translateBrowserError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  const guidance: string[] = [];
  if (
    lower.includes("unable to connect") ||
    lower.includes("econnrefused") ||
    lower.includes("connect") ||
    lower.includes("target closed")
  ) {
    guidance.push(
      "Next steps: run browser action=targets to confirm the target name, start Chrome with --remote-debugging-port, and verify the CDP URL is reachable from this pi process.",
    );
  }
  if (
    lower.includes("no pages are open") ||
    (lower.includes("page") &&
      (lower.includes("closed") || lower.includes("crash") || lower.includes("detached")))
  ) {
    guidance.push(
      "Next steps: run browser action=pages to refresh page state, or browser action=newPage to create a fresh active page.",
    );
  }
  if (
    lower.includes("timeout") ||
    lower.includes("waiting for") ||
    lower.includes("strict mode violation")
  ) {
    guidance.push(
      "Next steps: run browser action=snapshot to inspect current content; try a more specific semantic locator, selector fallback, or browser action=wait with a longer timeout.",
    );
  }
  if (lower.includes("control state is human")) {
    guidance.push(
      "Next steps: wait for the human, or use browser action=control args.state=agent when control should return to the agent.",
    );
  }
  return [message, ...guidance].join("\n");
}
