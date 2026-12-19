import { describe, expect, it } from "vitest";
import { readModelAnnotations } from "../agent-settings";

describe("model annotations", () => {
  it("decodes model annotations from effective settings", () => {
    const annotations = readModelAnnotations({
      modelAnnotations: { "provider/model": ["project"], "provider/other": ["global only"] },
      extensions: ["global-extension"],
    });
    expect(annotations).toEqual({
      "provider/model": ["project"],
      "provider/other": ["global only"],
    });
  });

  it.each([
    { scenario: "empty settings", settings: {} },
    { scenario: "non-object settings", settings: "not json" },
    {
      scenario: "invalid annotations",
      settings: { modelAnnotations: { "test/model": [123] } },
    },
    {
      scenario: "invalid extension settings",
      settings: {
        modelAnnotations: { "test/model": ["preferred"] },
        extensions: 1,
      },
    },
  ])("returns no annotations for $scenario", ({ settings }) => {
    expect(readModelAnnotations(settings)).toEqual({});
  });
});
