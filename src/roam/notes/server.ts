import { once } from "node:events";
import { dirname, isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import {
  MAX_LIST_CURSOR_LENGTH,
  MAX_NOTE_BYTES,
  MAX_SEARCH_QUERY_LENGTH,
  MAX_SEARCH_RESULTS,
  NotesProviderError,
} from "../../extensions/notes/domain.ts";
import { ObsidianReader, resolveVaultRoot } from "../../extensions/notes/obsidian-reader.ts";

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const annotations = { readOnlyHint: true, openWorldHint: false };
const limit = { type: "integer", minimum: 1, maximum: MAX_SEARCH_RESULTS };
const notePath = { type: "string", maxLength: 1024 };
const listCursor = { type: "string", maxLength: MAX_LIST_CURSOR_LENGTH };
const searchQuery = { type: "string", maxLength: MAX_SEARCH_QUERY_LENGTH };
const tools = [
  {
    name: "list",
    description:
      "List visible Markdown notes by vault-relative prefix. Pass nextCursor as cursor with the same prefix to continue.",
    annotations,
    inputSchema: {
      type: "object",
      properties: {
        prefix: notePath,
        cursor: listCursor,
        limit,
      },
      additionalProperties: false,
    },
  },
  {
    name: "read",
    description: `Read one vault-relative Markdown file, up to ${MAX_NOTE_BYTES} bytes.`,
    annotations,
    inputSchema: {
      type: "object",
      properties: { path: notePath },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "search",
    description:
      "Find a literal string in Markdown paths or contents, ignoring case. Returns paths and matching snippets.",
    annotations,
    inputSchema: {
      type: "object",
      properties: { query: searchQuery, limit },
      required: ["query"],
      additionalProperties: false,
    },
  },
];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function error(code: number, message: string) {
  return { error: { code, message } };
}

function content(text: string, isError = false) {
  return { result: { content: [{ type: "text", text }], isError } };
}

function boundedString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length <= maxLength;
}

function validLimit(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= limit.minimum &&
    value <= limit.maximum
  );
}

function execute(reader: ObsidianReader, name: string, args: Record<string, unknown>) {
  const { path, prefix, cursor, query, limit: count = limit.maximum } = args;
  if (!validLimit(count)) return;
  switch (name) {
    case "list":
      if (prefix !== undefined && !boundedString(prefix, notePath.maxLength)) return;
      if (cursor !== undefined && !boundedString(cursor, listCursor.maxLength)) return;
      return reader.list({ prefix, cursor, limit: count });
    case "read":
      if (!boundedString(path, notePath.maxLength)) return;
      return reader.read(path);
    case "search":
      if (!boundedString(query, searchQuery.maxLength)) return;
      return reader.search({ query, limit: count });
  }
}

async function call(reader: ObsidianReader, params: Record<string, unknown>) {
  const tool = tools.find((candidate) => candidate.name === params.name);
  if (!tool) return error(-32602, "Unknown notes tool.");
  const args = params.arguments === undefined ? {} : params.arguments;
  const invalid = error(-32602, `Invalid arguments for ${tool.name}.`);
  if (
    !isObject(args) ||
    Object.keys(args).some((key) => !Object.hasOwn(tool.inputSchema.properties, key))
  )
    return invalid;
  try {
    const result = await execute(reader, tool.name, args);
    return result === undefined ? invalid : content(JSON.stringify(result));
  } catch (cause) {
    if (cause instanceof NotesProviderError)
      return content(`${cause.code}: ${cause.message}`, true);
    return error(-32603, "Internal notes error.");
  }
}

async function respond(reader: ObsidianReader, method: string, params: unknown) {
  if (!isObject(params)) return error(-32602, "Expected object parameters.");
  switch (method) {
    case "initialize": {
      const requested = params.protocolVersion;
      if (typeof requested !== "string") return error(-32602, "Missing protocol version.");
      return {
        result: {
          protocolVersion: versions.includes(requested) ? requested : versions[0],
          capabilities: { tools: {} },
          serverInfo: { name: "notes", version: "1.0.0" },
        },
      };
    }
    case "ping":
      return { result: {} };
    case "tools/list":
      return { result: { tools } };
    case "tools/call":
      return call(reader, params);
    default:
      return error(-32601, "Method not found.");
  }
}

async function handleLine(reader: ObsidianReader, line: string) {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return { id: null, ...error(-32700, "Parse error.") };
  }
  if (!isObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return { id: null, ...error(-32600, "Invalid request.") };
  }
  const { id, method, params = {} } = message;
  if (id === undefined) return; // Notifications never receive a response.
  if (typeof id !== "string" && !Number.isSafeInteger(id)) {
    return { id: null, ...error(-32600, "Invalid request id.") };
  }
  return { id, ...(await respond(reader, method, params)) };
}

async function main() {
  const [vault, ...extra] = process.argv.slice(2);
  if (!vault || !isAbsolute(vault) || extra.length > 0) {
    throw new Error("Usage: node src/roam/notes/server.ts /absolute/path/to/vault");
  }
  const root = await resolveVaultRoot(vault);
  if (dirname(root) === root) throw new Error("The vault cannot be a filesystem root.");
  const reader = new ObsidianReader(root);
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    const response = await handleLine(reader, line);
    if (response && !process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...response }) + "\n")) {
      await once(process.stdout, "drain");
    }
  }
}

await main().catch((cause: unknown) => {
  console.error(cause instanceof Error ? cause.message : "Cannot start notes server.");
  process.exitCode = 1;
});
