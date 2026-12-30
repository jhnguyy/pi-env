import { spawnSync } from "node:child_process";
import { copyFile, link, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { MAX_NOTE_BYTES, MAX_SEARCH_QUERY_LENGTH } from "../../../extensions/notes/domain";
import * as TempDir from "../../../packages/test-support/temp-dir";

const entry = "src/roam/notes/server.ts";
const initialize = {
  id: 0,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "notes-test", version: "1" },
  },
};

function call(id: number, name: string, args: Record<string, unknown>) {
  return { id, method: "tools/call", params: { name, arguments: args } };
}

async function fixture() {
  const root = await TempDir.forTest("roam-notes-");
  const vault = join(root, "vault");
  await mkdir(vault);
  // Run the standalone sources away from the checkout's node_modules and Pi installation.
  for (const file of [
    entry,
    "src/extensions/notes/domain.ts",
    "src/extensions/notes/obsidian-reader.ts",
  ]) {
    await mkdir(join(root, dirname(file)), { recursive: true });
    await copyFile(file, join(root, file));
  }
  function run(args: string[], requests: object[]) {
    const input = requests
      .map((request) => JSON.stringify({ jsonrpc: "2.0", ...request }) + "\n")
      .join("");
    return spawnSync(process.execPath, [entry, ...args], {
      cwd: root,
      env: { HOME: root },
      input,
      encoding: "utf8",
      timeout: 5000,
    });
  }
  function exchange(...requests: object[]) {
    const child = run([vault], [initialize, { method: "notifications/initialized" }, ...requests]);
    expect(child.status, child.stderr).toBe(0);
    return child.stdout
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
  }
  return { root, vault, run, exchange };
}

it("requires a single absolute vault directory before accepting requests", async () => {
  const { root, run } = await fixture();
  for (const args of [
    [],
    ["/"],
    ["vault"],
    [join(root, "missing")],
    [join(root, entry)],
    [root, root],
  ]) {
    const child = run(args, [initialize]);
    expect(child.status).toBe(1);
    expect(child.stdout).toBe("");
  }
});

it("negotiates read-only tools and serves the same visible notes over stdio", async () => {
  const { vault, exchange } = await fixture();
  const content = "# Topic\nA Needle";
  await mkdir(join(vault, "wiki"));
  await writeFile(join(vault, "wiki/topic.md"), content);
  await writeFile(join(vault, "other.md"), "unrelated");
  await writeFile(join(vault, ".hidden.md"), content);
  await writeFile(join(vault, "other.txt"), content);
  const responses = exchange(
    { id: "tools", method: "tools/list" },
    call(1, "list", { prefix: "wiki/" }),
    call(2, "read", { path: "wiki/topic.md" }),
    call(3, "search", { query: "needle" }),
    call(4, "write", { path: "wiki/topic.md", content: "replace" }),
    call(5, "delete", { path: "wiki/topic.md" }),
  );
  expect(responses).toMatchObject([
    {
      jsonrpc: "2.0",
      id: 0,
      result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } },
    },
    {
      id: "tools",
      result: {
        tools: ["list", "read", "search"].map((name) => ({
          name,
          annotations: { readOnlyHint: true },
        })),
      },
    },
    { id: 1 },
    { id: 2 },
    { id: 3 },
    { id: 4, error: { code: -32602 } },
    { id: 5, error: { code: -32602 } },
  ]);
  const results = responses.slice(2, 5).map((reply) => JSON.parse(reply.result.content[0].text));
  expect(results).toMatchObject([
    { entries: [{ path: "wiki/topic.md" }] },
    { path: "wiki/topic.md", content, revision: expect.any(String) },
    [{ path: "wiki/topic.md", title: "Topic", snippet: "A Needle" }],
  ]);
  expect(await readFile(join(vault, "wiki/topic.md"), "utf8")).toBe(content);
});

it("excludes hidden and linked files and rejects attempts to read them or escape the vault", async () => {
  const { root, vault, exchange } = await fixture();
  const outside = join(root, "outside.md");
  await writeFile(outside, "private");
  await mkdir(join(vault, ".obsidian"));
  await writeFile(join(vault, ".obsidian/config.md"), "private");
  await symlink(root, join(vault, "alias"));
  await link(outside, join(vault, "linked.md"));
  const paths = [outside, "../outside.md", ".obsidian/config.md", "alias/outside.md", "linked.md"];
  const [, inventory, search, ...denials] = exchange(
    call(1, "list", {}),
    call(2, "search", { query: "private" }),
    ...paths.map((path, index) => call(index + 3, "read", { path })),
  );
  expect(JSON.parse(inventory.result.content[0].text)).toEqual({ entries: [] });
  expect(JSON.parse(search.result.content[0].text)).toEqual([]);
  expect(denials).toMatchObject(paths.map(() => ({ result: { isError: true } })));
  expect(JSON.stringify(denials)).not.toContain("private");
});

it("enforces note and argument bounds without losing the stdio connection", async () => {
  const { vault, exchange } = await fixture();
  await writeFile(join(vault, "large.md"), "x".repeat(MAX_NOTE_BYTES + 1));
  const [, ...replies] = exchange(
    call(1, "read", { path: "large.md" }),
    call(2, "search", { query: "x".repeat(MAX_SEARCH_QUERY_LENGTH + 1) }),
    call(3, "list", { limit: 0 }),
    call(4, "read", { path: "large.md", vaultPath: "/" }),
    { id: 5, method: "ping" },
  );
  expect(replies).toMatchObject([
    {
      id: 1,
      result: { isError: true, content: [{ text: expect.stringContaining("resource-limit") }] },
    },
    { id: 2, error: { code: -32602 } },
    { id: 3, error: { code: -32602 } },
    { id: 4, error: { code: -32602 } },
    { id: 5, result: {} },
  ]);
});
