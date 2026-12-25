import { lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fixture, privateRepository, roots } from "./fixture";

describe("private repository share", () => {
  it("exports through Pi and saves the repository default branch on first use", async () => {
    const f = fixture({ ...privateRepository, default_branch: "shares" });
    await f.invoke();
    expect(f.uploads).toHaveLength(1);
    expect(f.uploads[0]?.["branch"]).toBe("shares");
    const body = f.uploads[0] as { content: string };
    const html = Buffer.from(body.content, "base64").toString();
    const data = html.match(
      /<script id="session-data" type="application\/json">([^<]+)<\/script>/,
    )?.[1];
    expect(data).toBeDefined();
    expect(Buffer.from(data!, "base64").toString()).toContain("synthetic private conversation");
    expect(JSON.parse(readFileSync(f.settings, "utf8"))).toEqual({
      theme: "dark",
      share: { repo: "owner/private-exports", branch: "shares" },
    });
    expect(f.notices.join("\n")).toContain("https://github.com/owner/private-exports/blob/");
  });

  it.each([
    { ...privateRepository, private: false },
    { ...privateRepository, permissions: { push: false } },
    { id: 123, private: true },
  ])("rejects unsafe repository metadata %j without saving or uploading", async (metadata) => {
    const f = fixture(metadata);
    await f.invoke();
    expect(f.uploads).toEqual([]);
    expect(JSON.parse(readFileSync(f.settings, "utf8"))).toEqual({ theme: "dark" });
    expect(f.notices.join("\n")).toContain("Share failed");
  });

  it.each([
    { ...privateRepository, private: false },
    { ...privateRepository, permissions: { push: false } },
    { ...privateRepository, id: 456 },
  ])("does not upload when the confirmed repository changes: %j", async (changedRepository) => {
    const f = fixture(privateRepository, changedRepository);
    await f.invoke();
    const confirmation = f.events.indexOf("confirm");
    const exported = f.events.indexOf("export");
    const revalidated = f.events.lastIndexOf("repository");
    expect(confirmation).toBeGreaterThanOrEqual(0);
    expect(exported).toBeGreaterThan(confirmation);
    expect(revalidated).toBeGreaterThan(exported);
    expect(f.uploads).toEqual([]);
    expect(f.notices.join("\n")).toContain("Share failed");
  });

  it.each([false, true])(
    "rejects a symlinked settings file without replacing it (dangling=%s)",
    async (dangling) => {
      const f = fixture();
      const target = `${f.settings}.target`;
      const original = readFileSync(f.settings, "utf8");
      if (!dangling) writeFileSync(target, original);
      rmSync(f.settings);
      symlinkSync(target, f.settings);
      await f.invoke();
      expect(lstatSync(f.settings).isSymbolicLink()).toBe(true);
      if (!dangling) expect(readFileSync(target, "utf8")).toBe(original);
      expect(f.uploads).toEqual([]);
      expect(f.notices.join("\n")).toContain("symlink");
    },
  );

  it("uses a configured repository without prompting", async () => {
    const f = fixture();
    writeFileSync(f.settings, JSON.stringify({ share: { repo: "owner/configured" } }));
    await f.reloadSettings();
    await f.invoke();
    expect(f.prompts).toBe(0);
    expect(f.uploads).toHaveLength(1);
    expect(f.requests[0]).toContain("repos/owner/configured");
    expect(f.requests.find((args) => args.includes("PUT"))?.join(" ")).toContain(
      "repos/owner/configured/contents/sessions/",
    );
  });

  it("reuses the saved default on a second invocation without prompting again", async () => {
    const f = fixture();
    await f.invoke();
    expect(f.prompts).toBe(1);
    expect(f.uploads).toHaveLength(1);

    await f.invoke();
    expect(f.prompts).toBe(1);
    expect(f.uploads).toHaveLength(2);
  });

  it("does not cache a default when global settings persistence fails", async () => {
    const f = fixture();
    writeFileSync(f.settings, "not-json");
    await f.invoke();
    expect(f.prompts).toBe(1);
    expect(f.uploads).toEqual([]);

    writeFileSync(f.settings, JSON.stringify({ theme: "dark" }));
    await f.invoke();
    expect(f.prompts).toBe(2);
    expect(f.uploads).toHaveLength(1);
  });

  it("refuses to overwrite a concurrent global default written after startup", async () => {
    const f = fixture();
    const concurrent = { share: { repo: "owner/other-session", branch: "shares" } };
    writeFileSync(f.settings, JSON.stringify(concurrent));
    await f.invoke();
    expect(f.prompts).toBe(1);
    expect(f.uploads).toEqual([]);
    expect(JSON.parse(readFileSync(f.settings, "utf8"))).toEqual(concurrent);
    expect(f.notices.join("\n")).toContain("owner/other-session");
  });

  it("rejects invalid effective share settings before any GitHub request", async () => {
    const f = fixture();
    const invalid = JSON.stringify({ share: { repo: "https://github.com/owner/repo" } });
    writeFileSync(f.settings, invalid);
    await f.reloadSettings();
    await f.invoke();
    expect(f.uploads).toEqual([]);
    expect(f.requests).toEqual([]);
    expect(readFileSync(f.settings, "utf8")).toBe(invalid);
    expect(f.notices.join("\n")).toContain("Invalid effective settings (share)");
  });

  it("preserves malformed global settings JSON without uploading", async () => {
    const f = fixture();
    writeFileSync(f.settings, "not-json");
    await f.reloadSettings();
    await f.invoke();
    expect(f.uploads).toEqual([]);
    expect(readFileSync(f.settings, "utf8")).toBe("not-json");
    expect(f.notices.join("\n")).toContain(f.settings);
  });

  it("ignores untrusted project share settings and lets trusted project overrides take precedence", async () => {
    const f = fixture();
    mkdirSync(join(f.projectSettings, ".."), { recursive: true });
    writeFileSync(
      f.projectSettings,
      JSON.stringify({ share: { repo: "owner/project-override", branch: "shares" } }),
    );
    await f.invoke();
    expect(f.prompts).toBe(1);
    expect(f.requests[0]).toContain("repos/owner/private-exports");
    expect(f.uploads[0]?.["branch"]).toBe("main");

    f.trustProject(true);
    await f.invoke();
    expect(f.prompts).toBe(1);
    expect(f.requests.some((args) => args.includes("repos/owner/project-override"))).toBe(true);
    expect(f.uploads[1]?.["branch"]).toBe("shares");
  });

  it.each(["malformed", "lost"] as const)(
    "reports committed uploads with an unusable %s response without inviting a blind retry",
    async (response) => {
      const f = fixture();
      f.github.uploadResponse = response;
      await f.invoke();
      expect(f.uploads).toHaveLength(1);
      const notices = f.notices.join("\n");
      expect(notices).toContain("owner/private-exports@main:sessions/");
      expect(notices).toContain("/share-private list");
      expect(notices).not.toContain("Share failed:");
      expect(notices).not.toContain("Shared privately:");
      expect(notices).toMatch(response === "malformed" ? /uploaded/i : /may|uncertain/i);
    },
  );

  it("warns about retained sensitive exports without reporting a successful upload as failed", async () => {
    const f = fixture();
    f.files.rm = async (path) => {
      if (typeof path === "string") roots.push(path);
      throw new Error("synthetic cleanup failure");
    };
    await expect(f.invoke()).resolves.toBeUndefined();
    expect(f.uploads).toHaveLength(1);
    expect(f.notices.join("\n")).toContain("Shared privately:");
    expect(f.notices.join("\n")).toContain("sensitive session data");
    expect(f.notices.join("\n")).not.toContain("Share failed:");
  });

  it.each(["upload", "delete"] as const)(
    "warns when %s commits before cancellation interrupts the response",
    async (action) => {
      const f = fixture();
      const controller = new AbortController();
      f.github.abortOnCommit = controller;
      await expect(f.invoke(controller.signal, action)).rejects.toBeDefined();
      expect(action === "upload" ? f.uploads : f.deletions).toHaveLength(1);
      const notices = f.notices.join("\n");
      expect(notices).toContain("owner/private-exports@main:sessions/");
      expect(notices).toContain("/share-private list");
      expect(notices).toMatch(/may|uncertain/i);
    },
  );

  it("does not start publication when its operation is already aborted", async () => {
    const f = fixture();
    await expect(f.invoke(AbortSignal.abort())).rejects.toThrow("interrupted");
    expect(f.requests).toEqual([]);
    expect(JSON.parse(readFileSync(f.settings, "utf8"))).toEqual({ theme: "dark" });
  });

  it("cancels a missing-repository prompt without effects", async () => {
    const f = fixture();
    f.cancel();
    await f.invoke();
    expect(f.uploads).toEqual([]);
    expect(f.requests).toEqual([]);
    expect(f.events).not.toContain("export");
    expect(JSON.parse(readFileSync(f.settings, "utf8"))).toEqual({ theme: "dark" });
  });

  it("does not publish when the disclosure confirmation is declined", async () => {
    const f = fixture();
    f.decline();
    await f.invoke();
    expect(f.uploads).toEqual([]);
    expect(f.events).not.toContain("export");
  });
});
