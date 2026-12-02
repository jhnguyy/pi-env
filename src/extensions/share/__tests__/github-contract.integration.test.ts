import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { exampleShare, privateRepository } from "./fixture";

const run = promisify(execFile);
const enabled = process.env["PI_ENV_SHARE_GITHUB_CONTRACT"] === "1";

// Read-only change detector for the real gh envelope and GitHub DTOs behind fixture.ts.
// Mutation and private-Pages scenarios remain synthetic; their sources are identified there.
it.skipIf(!enabled)("corroborates the GitHub fixture with real read-only responses", async () => {
  const repository = "repos/jhnguyy/pi-env";
  for (const endpoint of [
    repository,
    `${repository}/branches/main`,
    `${repository}/contents?ref=main`,
    `${repository}/contents/LICENSE?ref=main`,
    `${repository}/pages`,
  ]) {
    const args = ["api", "--hostname", "github.com", "--include", "--method", "GET", endpoint];
    if (endpoint.includes("/contents/"))
      args.push("-H", "Accept: application/vnd.github.object+json");
    // gh exits nonzero for a genuine 404, but still returns its HTTP envelope.
    const response = await run("gh", args, {
      timeout: 4000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, GH_DEBUG: "" },
    })
      .then(({ stdout }) => ({ stdout, exitCode: 0 }))
      .catch((error: unknown) => {
        if (
          typeof error === "object" &&
          error !== null &&
          "stdout" in error &&
          typeof error.stdout === "string" &&
          "code" in error &&
          typeof error.code === "number"
        )
          return { stdout: error.stdout, exitCode: error.code };
        throw error;
      });
    const envelope = /^HTTP\/\d+(?:\.\d+)? ([1-5]\d{2})[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n/.exec(
      response.stdout,
    );
    expect(
      envelope,
      `${endpoint}: real gh must supply the fixture's status/header/body envelope`,
    ).not.toBeNull();
    const status = Number(envelope![1]);
    expect(response.exitCode, endpoint).toBe(status >= 400 ? 1 : 0);
    const body = JSON.parse(response.stdout.slice(envelope![0].length));
    if (endpoint === repository) {
      expect(status, endpoint).toBe(200);
      for (const [key, value] of Object.entries(privateRepository)) {
        expect(typeof body[key], `${endpoint}: ${key}`).toBe(typeof value);
      }
      expect(typeof body.permissions?.push).toBe("boolean");
    } else if (endpoint.includes("/branches/")) {
      expect(status, endpoint).toBe(200);
      expect(body.name).toBe("main");
    } else if (endpoint.includes("/contents")) {
      expect(status, endpoint).toBe(200);
      expect(Array.isArray(body)).toBe(!endpoint.includes("/contents/"));
      const file = Array.isArray(body)
        ? body.find((entry: Record<string, unknown>) => entry["type"] === "file")
        : body;
      expect(file).toBeDefined();
      for (const [key, value] of Object.entries(exampleShare)) {
        expect(typeof file[key], `${endpoint}: ${key}`).toBe(typeof value);
      }
    } else {
      expect([200, 404]).toContain(status);
      if (status === 200) {
        expect({ public: typeof body.public, html_url: typeof body.html_url }).toEqual({
          public: "boolean",
          html_url: "string",
        });
      }
    }
  }
});
