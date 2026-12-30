import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Check } from "typebox/value";
import { describe, expect, it, vi } from "vitest";
import { applyExactEdits, createNotesContract, type NotesParams } from "../contract";
import {
  MAX_LIST_CURSOR_LENGTH,
  MAX_NOTE_BYTES,
  type NoteSearchResult,
  type NotesProvider,
} from "../../../packages/notes/domain";
import { vaultFixture } from "./vault-fixture";
import * as CodingAgent from "../coding-agent";

// Provider-boundary cases include responses the Obsidian provider cannot produce.
function provider(): NotesProvider {
  return {
    id: "test",
    list: vi.fn(async () => ({ entries: [{ path: "anywhere/note.md" }] })),
    read: vi.fn(async (path: string) => ({ path, content: "content", revision: "rev-1" })),
    search: vi.fn(async () => [{ path: "records/2026/09/01.md", title: "Record" }]),
    write: vi.fn(async (request) => ({ path: request.path, revision: "rev-2" })),
    delete: vi.fn(async (request) => ({ path: request.path })),
  };
}

const run = (contract: ReturnType<typeof createNotesContract>, params: NotesParams) =>
  contract.execute(params, { cwd: "/repo" });

describe("notes tool contract", () => {
  it("names missing and unused fields before contacting the provider", async () => {
    const fake = provider();
    const contract = createNotesContract(fake);
    const misplaced = { action: "write", path: "projects/plan.md", text: "# Plan" } as const;
    expect(Check(contract.parameters, misplaced)).toBe(true);
    await expect(run(contract, misplaced)).rejects.toThrow(
      "notes write requires content, revision",
    );
    await expect(
      run(contract, { action: "write", path: "a.md", content: "", revision: null, text: "x" }),
    ).rejects.toThrow("notes write does not take text");
    await expect(run(contract, { action: "search" })).rejects.toThrow(
      "notes search requires query",
    );
    await expect(
      run(contract, { action: "append", path: "wiki/a.md", text: "x", kind: "followup" }),
    ).rejects.toThrow("kind only for inbox");
    await expect(run(contract, { action: "read", path: "wiki/a.md", limit: 5 })).rejects.toThrow(
      "only for folders",
    );
    expect(Check(contract.parameters, { action: "read", limit: 201 })).toBe(false);
    for (const method of [fake.list, fake.read, fake.write, fake.search]) {
      expect(method).not.toHaveBeenCalled();
    }
  });

  it("lists the top level and folders one level deep with folder-bound cursors", async () => {
    const initial = {
      "root.md": "root",
      "wiki/root.md": "root",
      "wiki/ai/one.md": "one",
      "wiki/ai/nested/two.md": "two",
      "wiki-old.md": "not in wiki",
    };
    const { provider: store, vault } = await vaultFixture(initial);
    const contract = createNotesContract(store);

    const top = await run(contract, { action: "read" });
    expect(top.details.items).toEqual([
      { kind: "folder", path: "wiki/", notes: 3 },
      expect.objectContaining({ kind: "file", path: "root.md" }),
      expect.objectContaining({ kind: "file", path: "wiki-old.md" }),
    ]);

    const first = await run(contract, { action: "read", path: "wiki", limit: 1 });
    expect(first.details.items).toEqual([{ kind: "folder", path: "wiki/ai/", notes: 2 }]);
    expect(first.content).toEqual([{ type: "text", text: expect.stringContaining("wiki/ai/") }]);
    const second = await run(contract, {
      action: "read",
      path: "wiki/",
      limit: 1,
      cursor: first.details.nextCursor,
    });
    expect(second.details.items).toEqual([
      expect.objectContaining({ kind: "file", path: "wiki/root.md" }),
    ]);
    expect(second.details.nextCursor).toBeUndefined();
    await expect(
      run(contract, { action: "read", path: "wiki/ai", cursor: first.details.nextCursor }),
    ).rejects.toThrow("mismatched");

    const file = await run(contract, { action: "read", path: "wiki/ai/one.md" });
    expect(file.details).toMatchObject({ path: "wiki/ai/one.md", revision: expect.any(String) });
    expect(file.content).toEqual([{ type: "text", text: expect.stringContaining("\none") }]);
    for (const [notePath, content] of Object.entries(initial)) {
      expect(await readFile(path.join(vault, notePath), "utf8")).toBe(content);
    }
  });

  it("returns schema-valid cursors for maximum UTF-8 folder entries", async () => {
    const folder = `projects/${("界".repeat(78) + "/").repeat(11)}${"界".repeat(78)}`;
    const target = `${folder}/${"界".repeat(64)}.md`;
    // This portable cursor limit exceeds some hosts' filesystem path limits.
    const fake = provider();
    vi.mocked(fake.list).mockResolvedValue({
      entries: [{ path: `${folder}/a.md` }, { path: target }],
    });
    const contract = createNotesContract(fake);

    const first = await run(contract, { action: "read", path: folder, limit: 1 });
    const cursor = first.details.nextCursor;
    if (cursor === undefined) throw new Error("Expected a continuation cursor");
    expect(cursor.length).toBeGreaterThan(4_096);
    expect(Check(contract.parameters, { action: "read", path: folder, cursor })).toBe(true);
    const second = await run(contract, { action: "read", path: folder, cursor });
    expect(second.details.items).toEqual([expect.objectContaining({ path: target })]);
    expect(
      Check(contract.parameters, {
        action: "read",
        cursor: "x".repeat(MAX_LIST_CURSOR_LENGTH + 1),
      }),
    ).toBe(false);
  });

  it("reads Inbox items oldest first without mutation and keeps Follow-up state", async () => {
    const { provider: store, vault } = await vaultFixture({
      "inbox/20260901.md":
        "## Follow-ups\n\n- [x] done\n- [ ] open\n\n## Notes\n\n```md\n- hidden example\n```\n-\n- first note\n  - detail\n",
      "inbox/20260902.md": "## Notes\n\n- later note\n",
      "inbox/daily/2026/08/01.md": "## Notes\n\n- legacy\n",
    });
    const contract = createNotesContract(store);
    const original = await store.read("inbox/20260901.md");

    const first = await run(contract, { action: "read", path: "inbox", limit: 3 });
    expect(first.details.items).toEqual([
      expect.objectContaining({
        date: "2026-09-01",
        kind: "followup",
        text: "done",
        checked: true,
      }),
      expect.objectContaining({ kind: "followup", text: "open", checked: false }),
      expect.objectContaining({ kind: "note", text: "first note", nestedDetails: ["- detail"] }),
    ]);
    const second = await run(contract, {
      action: "read",
      path: "inbox",
      cursor: first.details.nextCursor,
    });
    expect(second.details.items).toEqual([
      expect.objectContaining({ date: "2026-09-02", text: "later note" }),
    ]);
    expect(second.details.nextCursor).toBeUndefined();

    const legacy = await run(contract, { action: "read", path: "inbox/daily" });
    expect(legacy.details.items).toEqual([{ kind: "folder", path: "inbox/daily/2026/", notes: 1 }]);
    expect(await store.read("inbox/20260901.md")).toEqual(original);
    expect(await readFile(path.join(vault, "inbox/20260902.md"), "utf8")).toBe(
      "## Notes\n\n- later note\n",
    );
  });

  it("lists inbox and records files when the path has a trailing slash", async () => {
    const { provider: store } = await vaultFixture({
      "records/2026/09/01.md": "## Worklog\n\n- shipped\n",
      "records/design.md": "# Design",
      "inbox/20260901.md": "## Notes\n\n- capture\n",
    });
    const contract = createNotesContract(store);

    const top = await run(contract, { action: "read" });
    expect(top.details.items).toContainEqual({ kind: "folder", path: "records/", notes: 2 });
    const records = await run(contract, { action: "read", path: "records/" });
    expect(records.details.items).toEqual([
      { kind: "folder", path: "records/2026/", notes: 1 },
      expect.objectContaining({ kind: "file", path: "records/design.md" }),
    ]);
    const inbox = await run(contract, { action: "read", path: "inbox/" });
    expect(inbox.details.items).toEqual([
      expect.objectContaining({ kind: "file", path: "inbox/20260901.md" }),
    ]);
  });

  it("rejects an item cursor after its daily note changes", async () => {
    const { provider: store } = await vaultFixture({
      "inbox/20260901.md": "## Notes\n\n- A\n- B\n",
    });
    const contract = createNotesContract(store);

    const first = await run(contract, { action: "read", path: "inbox", limit: 1 });
    expect(first.details.items).toEqual([expect.objectContaining({ text: "A" })]);
    const { revision } = await store.read("inbox/20260901.md");
    await run(contract, {
      action: "edit",
      path: "inbox/20260901.md",
      revision,
      edits: [{ oldText: "- A\n", newText: "" }],
    });
    await expect(
      run(contract, { action: "read", path: "inbox", cursor: first.details.nextCursor }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("previews an oversized item and keeps the cursor visible after CLI truncation", async () => {
    const nested = Array.from({ length: 2_010 }, (_, index) => `  - detail ${index}`).join("\n");
    const { provider: store } = await vaultFixture({
      "inbox/20260901.md": `## Notes\n\n- ${"x".repeat(33_000)}\n- huge\n${nested}\n- small\n`,
    });
    const domain = createNotesContract(store);

    const first = await run(domain, { action: "read", path: "inbox" });
    expect(first.details.items).toEqual([
      expect.objectContaining({ truncated: true, sourcePath: "inbox/20260901.md" }),
      expect.objectContaining({ text: "huge", truncated: true, nestedDetails: [] }),
      expect.objectContaining({ text: "small" }),
    ]);

    const cli = CodingAgent.createCodingAgentNotesContract(store);
    const page = await cli.execute({ action: "read", path: "inbox", limit: 1 }, { cwd: "/repo" });
    expect(page.details.nextCursor).toEqual(expect.any(String));
    expect(page.content[0]?.text).toContain(`pass cursor ${page.details.nextCursor}`);
  });

  it("accepts only dated appends that read back whole", async () => {
    const { provider: store, vault } = await vaultFixture();
    const contract = createNotesContract(store, { now: () => new Date(2026, 8, 12) });
    const multiline = (lines: number) =>
      ["Summary", ...Array<string>(lines).fill("x"), "z"].join("\n");

    // Few raw bytes, but each line adds JSON array overhead when read back.
    for (const target of ["inbox", "records"]) {
      await expect(
        run(contract, { action: "append", path: target, text: multiline(2_039) }),
      ).rejects.toMatchObject({ code: "resource-limit" });
    }
    await expect(stat(path.join(vault, "inbox/20260912.md"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    await run(contract, { action: "append", path: "inbox", text: multiline(1_000) });
    await run(contract, { action: "append", path: "records", text: multiline(1_000) });
    for (const view of ["inbox", "records"]) {
      const [item] = (await run(contract, { action: "read", path: view })).details.items ?? [];
      expect(item).toMatchObject({ text: "Summary" });
      expect(item).not.toHaveProperty("truncated");
      expect((item as { nestedDetails: string[] }).nestedDetails).toHaveLength(1_001);
    }
  });

  it("checks a dated append in the existing note before saving it", async () => {
    const detail = Array.from({ length: 2_100 }, () => "  - d").join("\n");
    const notes = {
      "inbox/20260912.md": "## Notes\n\n- older\n\n```md\n- still in a fence\n",
      "records/2026/09/12.md": `## Worklog\n\n-\n${detail}\n`,
    };
    const { provider: store, vault } = await vaultFixture(notes);
    const contract = createNotesContract(store, { now: () => new Date(2026, 8, 12) });

    // An unclosed fence would hide the capture from read inbox.
    await expect(
      run(contract, { action: "append", path: "inbox", text: "hidden capture" }),
    ).rejects.toMatchObject({ code: "unreadable-item" });
    // A note that starts like a checkbox is not a Note item.
    await expect(
      run(contract, { action: "append", path: "inbox", text: "[ ] looks like a task" }),
    ).rejects.toMatchObject({ code: "unreadable-item" });
    // Filling the placeholder would adopt the indented lines below it.
    await expect(
      run(contract, { action: "append", path: "records", text: "short" }),
    ).rejects.toMatchObject({ code: "resource-limit" });
    for (const [notePath, content] of Object.entries(notes)) {
      expect(await readFile(path.join(vault, notePath), "utf8")).toBe(content);
    }

    // An unclosed fence in the new text would hide the captures after it.
    const placeholder = "## Notes\n\n-\n- existing capture\n";
    await writeFile(path.join(vault, "inbox/20260912.md"), placeholder);
    await expect(
      run(contract, { action: "append", path: "inbox", text: "summary\n```md\nexample" }),
    ).rejects.toMatchObject({ code: "unreadable-item" });
    expect(await readFile(path.join(vault, "inbox/20260912.md"), "utf8")).toBe(placeholder);
    expect((await run(contract, { action: "read", path: "inbox" })).details.items).toEqual([
      expect.objectContaining({ text: "existing capture" }),
    ]);

    await writeFile(path.join(vault, "inbox/20260912.md"), "## Notes\n\n- older\n\n## Other\n");
    await run(contract, { action: "append", path: "inbox", text: "visible\nwith detail" });
    const read = await run(contract, { action: "read", path: "inbox" });
    expect(read.details.items).toEqual([
      expect.objectContaining({ text: "older" }),
      expect.objectContaining({ text: "visible", nestedDetails: ["with detail"] }),
    ]);
  });

  it("reads Worklog items newest first within the selected year or month", async () => {
    const { provider: store } = await vaultFixture({
      "records/2026/08/31.md": "## Worklog\n\n- august\n",
      "records/2026/09/01.md": "## Worklog\n\n- first\n- second\n",
      "records/2026/09/02.md": "## Notes\n\n- not work\n",
      "records/2026/09/03.md": "## Worklog\n\n- third\n",
      "records/health/subject.md": "## Worklog\n\n- subject record\n",
    });
    const contract = createNotesContract(store);

    const firstPage = await run(contract, { action: "read", path: "records", limit: 2 });
    expect(firstPage.details.items).toEqual([
      expect.objectContaining({ date: "2026-09-03", text: "third" }),
      expect.objectContaining({ date: "2026-09-01", text: "first" }),
    ]);
    const secondPage = await run(contract, {
      action: "read",
      path: "records",
      cursor: firstPage.details.nextCursor,
    });
    expect(secondPage.details.items).toEqual([
      expect.objectContaining({ text: "second" }),
      expect.objectContaining({ text: "august" }),
    ]);

    const september = await run(contract, { action: "read", path: "records/2026/09" });
    expect(september.details.items).toEqual([
      expect.objectContaining({ text: "third" }),
      expect.objectContaining({ text: "first" }),
      expect.objectContaining({ text: "second" }),
    ]);
    await expect(
      run(contract, {
        action: "read",
        path: "records/2026/09",
        cursor: firstPage.details.nextCursor,
      }),
    ).rejects.toThrow("mismatched");

    const subjects = await run(contract, { action: "read", path: "records/health" });
    expect(subjects.details.items).toEqual([
      expect.objectContaining({ kind: "file", path: "records/health/subject.md" }),
    ]);
  });

  it("continues item reads after the per-call document budget", async () => {
    const records: Record<string, string> = {
      "records/2026/01/01.md": "## Worklog\n\n- found\n",
    };
    for (let day = 2; day <= 31; day += 1) {
      records[`records/2026/01/${String(day).padStart(2, "0")}.md`] = "## Notes\n\n- none\n";
    }
    for (const day of ["01", "02"]) records[`records/2026/02/${day}.md`] = "## Notes\n\n- none\n";
    const { provider: store } = await vaultFixture(records);
    const contract = createNotesContract(store);

    const first = await run(contract, { action: "read", path: "records" });
    expect(first.details.items).toEqual([]);
    const second = await run(contract, {
      action: "read",
      path: "records",
      cursor: first.details.nextCursor,
    });
    expect(second.details.items).toEqual([expect.objectContaining({ text: "found" })]);
  });

  it("continues before structured item details exceed their byte budget", async () => {
    const texts = ["a", "b", "c", "d", "e"].map((letter) => letter.repeat(7_000));
    const { provider: store } = await vaultFixture({
      "records/2026/09/01.md": `## Worklog\n\n${texts.map((text) => `- ${text}`).join("\n")}\n`,
    });
    const contract = createNotesContract(store);

    const first = await run(contract, { action: "read", path: "records/2026" });
    expect(first.details.items).toEqual(
      texts.slice(0, 4).map((text) => expect.objectContaining({ text })),
    );
    const second = await run(contract, {
      action: "read",
      path: "records/2026",
      cursor: first.details.nextCursor,
    });
    expect(second.content).toEqual([{ type: "text", text: expect.stringContaining(texts[4]) }]);
  });

  it("appends dated Inbox and Worklog items for the process-local date", async () => {
    const { provider: store, vault } = await vaultFixture({
      "inbox/20260912.md":
        "# Context\r\n\r\n```md\r\n## Follow-ups\r\n- [ ]\r\n```\r\n\r\n## Follow-ups\r\n\r\n- [ ]\r\n\r\n## Notes\r\n\r\n- old\r\n\r\n## Other\r\n\r\nkeep\r\n",
      "records/2026/09/12.md": "---\ntype: record\n---\n# Record\n\n## Decisions\n\nkeep\n",
    });
    const contract = createNotesContract(store, { now: () => new Date(2026, 8, 12, 23, 59) });

    await run(contract, { action: "append", path: "inbox", kind: "followup", text: "new task" });
    await run(contract, { action: "append", path: "inbox/", text: "plain note" });
    await run(contract, { action: "append", path: "records", text: "Shipped the contract" });

    expect(await readFile(path.join(vault, "inbox/20260912.md"), "utf8")).toBe(
      "# Context\r\n\r\n```md\r\n## Follow-ups\r\n- [ ]\r\n```\r\n\r\n## Follow-ups\r\n\r\n- [ ] new task\r\n\r\n## Notes\r\n\r\n- old\r\n- plain note\r\n\r\n## Other\r\n\r\nkeep\r\n",
    );
    expect(await readFile(path.join(vault, "records/2026/09/12.md"), "utf8")).toContain(
      "## Decisions\n\nkeep\n\n## Worklog\n\n- Shipped the contract\n",
    );
    await expect(stat(path.join(vault, "inbox/20260913.md"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("appends text to a file, creating it when absent", async () => {
    const { provider: store, vault } = await vaultFixture({ "wiki/log.md": "first" });
    const contract = createNotesContract(store);

    await run(contract, { action: "append", path: "wiki/log.md", text: "second\n" });
    await run(contract, { action: "append", path: "wiki/log.md", text: "third" });
    await run(contract, { action: "append", path: "wiki/new.md", text: "fresh" });

    expect(await readFile(path.join(vault, "wiki/log.md"), "utf8")).toBe("first\nsecond\nthird");
    expect(await readFile(path.join(vault, "wiki/new.md"), "utf8")).toBe("fresh");
  });

  it("rejects an append that would exceed the note byte limit", async () => {
    const notePath = "inbox/20260912.md";
    const prefix = "## Notes\n\n- ";
    const original = prefix + "x".repeat(MAX_NOTE_BYTES - prefix.length);
    const { provider: store, vault } = await vaultFixture({ [notePath]: original });
    const contract = createNotesContract(store, { now: () => new Date(2026, 8, 12) });

    await expect(
      run(contract, { action: "append", path: "inbox", text: "overflow" }),
    ).rejects.toMatchObject({ code: "resource-limit" });
    expect(await readFile(path.join(vault, notePath), "utf8")).toBe(original);
  });

  it("rejects a concurrent append without replacing the newer content", async () => {
    const notePath = "inbox/20260912.md";
    const { provider: store, vault } = await vaultFixture(
      { [notePath]: "## Notes\n\n- current\n" },
      {
        beforeCommit: async (target) => {
          await writeFile(target, "## Notes\n\n- concurrent\n");
        },
      },
    );
    const contract = createNotesContract(store, { now: () => new Date(2026, 8, 12) });

    await expect(
      run(contract, { action: "append", path: "inbox", text: "unsafe append" }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(await readFile(path.join(vault, notePath), "utf8")).toBe("## Notes\n\n- concurrent\n");
  });

  it("writes, edits, and deletes files with persisted revision guards", async () => {
    const { provider: store, vault } = await vaultFixture({ "wiki/existing.md": "old" });
    const contract = createNotesContract(store);
    const target = path.join(vault, "projects/nested/note.md");

    const created = await run(contract, {
      action: "write",
      path: "projects/nested/note.md",
      content: "alpha beta",
      revision: null,
    });
    expect(await readFile(target, "utf8")).toBe("alpha beta");
    await expect(
      run(contract, { action: "write", path: "wiki/existing.md", content: "x", revision: null }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(await readFile(path.join(vault, "wiki/existing.md"), "utf8")).toBe("old");

    const read = await run(contract, { action: "read", path: "projects/nested/note.md" });
    expect(read.details.revision).toBe(created.details.revision);
    expect(read.content).toEqual([
      { type: "text", text: expect.stringContaining(`revision="${read.details.revision}"`) },
    ]);
    const edited = await run(contract, {
      action: "edit",
      path: "projects/nested/note.md",
      revision: read.details.revision,
      edits: [{ oldText: "beta", newText: "gamma alpha" }],
    });
    const persisted = await store.read("projects/nested/note.md");
    expect(persisted.revision).toBe(edited.details.revision);
    expect(await readFile(target, "utf8")).toBe("alpha gamma alpha");

    await expect(
      run(contract, {
        action: "edit",
        path: "projects/nested/note.md",
        revision: read.details.revision,
        edits: [{ oldText: "gamma", newText: "stale" }],
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    for (const [oldText, message] of [
      ["absent", "not found"],
      ["alpha", "more than once"],
    ]) {
      await expect(
        run(contract, {
          action: "edit",
          path: "projects/nested/note.md",
          revision: persisted.revision,
          edits: [{ oldText, newText: "unsafe" }],
        }),
      ).rejects.toThrow(message);
      expect(await store.read("projects/nested/note.md")).toEqual(persisted);
    }
    await expect(
      run(contract, {
        action: "delete",
        path: "projects/nested/note.md",
        revision: read.details.revision,
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    await run(contract, {
      action: "delete",
      path: "projects/nested/note.md",
      revision: persisted.revision,
    });
    await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("searches through the provider within the result limit", async () => {
    const fake = provider();
    const searchResults = [
      { path: "wiki/one.md", extra: "must not escape" },
      { path: "wiki/two.md" },
    ] satisfies readonly (NoteSearchResult & { readonly extra?: string })[];
    vi.mocked(fake.search).mockResolvedValue(searchResults);
    const contract = createNotesContract(fake);

    const search = await run(contract, { action: "search", query: "topic", limit: 1 });
    expect(fake.search).toHaveBeenCalledWith({ query: "topic", limit: 1 }, undefined);
    expect(search.details).toMatchObject({ results: [{ path: "wiki/one.md" }], truncated: true });
    expect(search.content).toEqual([
      { type: "text", text: expect.stringContaining("wiki/one.md") },
    ]);
  });

  it("pages a long file within the CLI output limits until it is complete", async () => {
    const content = `${Array.from({ length: 2_500 }, (_, index) => `line ${index + 1}`).join("\n")}\n${"界".repeat(40_000)}\nlast line`;
    const { provider: store } = await vaultFixture({ "wiki/long.md": content });
    const cli = CodingAgent.createCodingAgentNotesContract(store);

    const pages: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await cli.execute(
        { action: "read", path: "wiki/long.md", ...(cursor === undefined ? {} : { cursor }) },
        { cwd: "/repo" },
      );
      expect(page.details.truncated).not.toBe(true);
      const text = page.content[0]?.text ?? "";
      cursor = page.details.nextCursor;
      if (cursor !== undefined) expect(text).toContain(`pass cursor ${cursor}`);
      const header = cursor === undefined ? 2 : 3;
      pages.push(text.split("\n").slice(header).join("\n"));
    } while (cursor !== undefined);

    expect(pages.length).toBeGreaterThan(3);
    expect(pages.join("")).toBe(content);
  });

  it("rejects a file cursor after the file changes", async () => {
    const content = Array.from({ length: 1_500 }, (_, index) => `line ${index}`).join("\n");
    const { provider: store } = await vaultFixture({ "wiki/long.md": content });
    const contract = createNotesContract(store);

    const first = await run(contract, { action: "read", path: "wiki/long.md" });
    expect(first.content).toEqual([
      { type: "text", text: expect.stringContaining("Lines 1–1000 of 1500") },
    ]);
    await run(contract, {
      action: "edit",
      path: "wiki/long.md",
      revision: first.details.revision,
      edits: [{ oldText: "line 0\n", newText: "" }],
    });
    await expect(
      run(contract, { action: "read", path: "wiki/long.md", cursor: first.details.nextCursor }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("rejects unsafe paths and oversized UTF-8 content before provider IO", async () => {
    const oversizedUtf8 = "é".repeat(Math.floor(MAX_NOTE_BYTES / 2) + 1);
    const fake = provider();
    const contract = createNotesContract(fake);
    await expect(run(contract, { action: "read", path: "../secret.md" })).rejects.toMatchObject({
      code: "path-escape",
    });
    await expect(run(contract, { action: "read", path: "@@note.md" })).rejects.toMatchObject({
      code: "invalid-path",
    });
    await expect(
      run(contract, { action: "read", path: "visible.txt:private.md" }),
    ).rejects.toMatchObject({ code: "invalid-path" });
    await expect(run(contract, { action: "read", path: "/absolute" })).rejects.toMatchObject({
      code: "invalid-path",
    });
    await expect(
      run(contract, { action: "write", path: "wiki/folder/", content: "x", revision: null }),
    ).rejects.toMatchObject({ code: "not-a-note" });
    await expect(
      run(contract, { action: "append", path: "wiki/folder", text: "x" }),
    ).rejects.toMatchObject({ code: "not-a-note" });
    await expect(
      run(contract, {
        action: "write",
        path: "wiki/large.md",
        content: oversizedUtf8,
        revision: null,
      }),
    ).rejects.toMatchObject({ code: "resource-limit" });
    expect(() => applyExactEdits("x", [{ oldText: "x", newText: oversizedUtf8 }])).toThrow(
      "exceeds",
    );
    expect(() => applyExactEdits("aaa", [{ oldText: "aa", newText: "b" }])).toThrow(
      "more than once",
    );
    expect(fake.read).not.toHaveBeenCalled();
    expect(fake.list).not.toHaveBeenCalled();
    expect(fake.write).not.toHaveBeenCalled();
  });

  it("validates provider results before exposing or trusting them", async () => {
    const fake = provider();
    const contract = createNotesContract(fake);
    vi.mocked(fake.read).mockResolvedValue({
      path: "../outside.md",
      content: "unsafe",
      revision: "revision",
    });
    await expect(run(contract, { action: "read", path: "wiki/note.md" })).rejects.toMatchObject({
      code: "path-escape",
    });

    vi.mocked(fake.read).mockResolvedValue({
      path: "wiki/other.md",
      content: "wrong note",
      revision: "revision",
    });
    await expect(run(contract, { action: "read", path: "wiki/note.md" })).rejects.toMatchObject({
      code: "invalid-provider",
    });

    vi.mocked(fake.write).mockResolvedValue({ path: "wiki/other.md", revision: "next" });
    await expect(
      run(contract, { action: "write", path: "wiki/note.md", content: "content", revision: null }),
    ).rejects.toMatchObject({ code: "invalid-provider" });

    vi.mocked(fake.list).mockResolvedValue({ entries: [{ path: "a.md" }, { path: "a.md" }] });
    await expect(run(contract, { action: "read" })).rejects.toMatchObject({
      code: "invalid-provider",
    });
  });

  it("requires explicit matching revision preconditions before mutation IO", async () => {
    const fake = provider();
    const contract = createNotesContract(fake);
    await expect(
      run(contract, { action: "write", path: "note.md", content: "content" }),
    ).rejects.toThrow("requires revision");
    await expect(
      run(contract, { action: "edit", path: "note.md", edits: [{ oldText: "a", newText: "b" }] }),
    ).rejects.toThrow("requires revision");
    await expect(
      run(contract, { action: "delete", path: "note.md", revision: null }),
    ).rejects.toThrow("requires the revision");
    await expect(
      run(contract, { action: "delete", path: "note.md", revision: "" }),
    ).rejects.toMatchObject({
      code: "invalid-revision",
    });
    // Obsidian also rejects stale writes; this boundary check proves the tool prevents write IO.
    await expect(
      run(contract, {
        action: "edit",
        path: "note.md",
        revision: "stale",
        edits: [{ oldText: "content", newText: "unsafe" }],
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(fake.write).not.toHaveBeenCalled();
    expect(fake.delete).not.toHaveBeenCalled();
  });
});
