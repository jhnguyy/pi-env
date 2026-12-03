import { describe, expect, it } from "vitest";
import { readModelAnnotations } from "../agent-settings";
import type { SettingsEnv } from "../settings";

function envWith(files: Record<string, string>, onRead?: (path: string) => void): SettingsEnv {
  return {
    globalSettingsPath: () => "/global/settings.json",
    projectSettingsPath: () => "/repo/.pi/settings.json",
    readFile: (path) => {
      onRead?.(path);
      if (path in files) return files[path];
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    },
  };
}

describe("model annotations", () => {
  it("uses shallow project precedence and reads each file once", () => {
    const reads: string[] = [];
    const annotations = readModelAnnotations(
      "/repo",
      envWith(
        {
          "/global/settings.json": JSON.stringify({
            modelAnnotations: { "provider/model": ["global"], "provider/other": ["global only"] },
            extensions: ["global-extension"],
          }),
          "/repo/.pi/settings.json": JSON.stringify({
            modelAnnotations: { "provider/model": ["project"] },
          }),
        },
        (path) => reads.push(path),
      ),
    );
    expect(annotations).toEqual({ "provider/model": ["project"] });
    expect(reads).toEqual(["/global/settings.json", "/repo/.pi/settings.json"]);
  });

  it.each([
    { scenario: "missing files", content: undefined },
    { scenario: "malformed settings JSON", content: "not json" },
    {
      scenario: "invalid annotations",
      content: JSON.stringify({ modelAnnotations: { "test/model": [123] } }),
    },
    {
      scenario: "invalid extension settings",
      content: JSON.stringify({
        modelAnnotations: { "test/model": ["preferred"] },
        extensions: 1,
      }),
    },
  ])("returns no annotations for $scenario", ({ content }) => {
    const files: Record<string, string> =
      content === undefined ? {} : { "/global/settings.json": content };
    expect(readModelAnnotations("/repo", envWith(files))).toEqual({});
  });
});
