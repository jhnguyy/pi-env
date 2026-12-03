import { describe, expect, it } from "vitest";
import { DevToolsAction } from "../action-contract";
import { buildClientRequest } from "../request";

describe("request builder", () => {
  const positionActions = [
    DevToolsAction.Hover,
    DevToolsAction.Definition,
    DevToolsAction.Implementation,
    DevToolsAction.References,
    DevToolsAction.IncomingCalls,
    DevToolsAction.OutgoingCalls,
    DevToolsAction.Rename,
  ] as const;

  it("keeps diagnostics paths as a bulk request", () => {
    expect(
      buildClientRequest({
        action: DevToolsAction.Diagnostics,
        path: ["/repo/a.ts", "/repo/b.ts"],
      }),
    ).toEqual({
      action: "diagnostics",
      paths: ["/repo/a.ts", "/repo/b.ts"],
    });
  });

  it("normalizes a diagnostics string path to a one-item bulk request", () => {
    expect(buildClientRequest({ action: DevToolsAction.Diagnostics, path: "/repo/a.ts" })).toEqual({
      action: "diagnostics",
      paths: ["/repo/a.ts"],
    });
  });

  it("builds workspace and document symbols requests", () => {
    expect(buildClientRequest({ action: DevToolsAction.Symbols, query: "User" })).toEqual({
      action: "symbols",
      path: undefined,
      query: "User",
    });

    expect(buildClientRequest({ action: DevToolsAction.Symbols, path: "/repo/a.ts" })).toEqual({
      action: "symbols",
      path: "/repo/a.ts",
      query: undefined,
    });
  });

  it("passes line and character only to single-position actions", () => {
    expect(
      buildClientRequest({
        action: DevToolsAction.Definition,
        path: "/repo/a.ts",
        line: 3,
        character: 14,
      }),
    ).toEqual({
      action: "definition",
      path: "/repo/a.ts",
      line: 3,
      character: 14,
    });
  });

  it("builds a rename request with the required new name", () => {
    expect(
      buildClientRequest({
        action: DevToolsAction.Rename,
        path: "/repo/a.ts",
        line: 3,
        character: 14,
        newName: "updatedName",
      }),
    ).toEqual({
      action: "rename",
      path: "/repo/a.ts",
      line: 3,
      character: 14,
      newName: "updatedName",
    });
  });

  it("returns action-specific validation errors for missing paths", () => {
    expect(() => buildClientRequest({ action: DevToolsAction.Diagnostics })).toThrow(
      "diagnostics requires a path.",
    );

    for (const action of positionActions) {
      const params = {
        action,
        line: 1,
        character: 1,
      };
      expect(() => buildClientRequest(params)).toThrow(`${action} requires a path.`);
    }
  });

  it("returns an absolute-path validation error for a relative rename path", () => {
    expect(() =>
      buildClientRequest({
        action: DevToolsAction.Rename,
        path: "src/a.ts",
        line: 1,
        character: 1,
        newName: "updatedName",
      }),
    ).toThrow("rename requires absolute paths.");
  });

  it("returns position validation errors for missing line or character", () => {
    for (const action of positionActions) {
      expect(() => buildClientRequest({ action, path: "/repo/a.ts", character: 1 })).toThrow(
        `${action} requires line and character values.`,
      );
      expect(() => buildClientRequest({ action, path: "/repo/a.ts", line: 1 })).toThrow(
        `${action} requires line and character values.`,
      );
    }
  });

  it("rejects non-integer or out-of-range positions", () => {
    const base = {
      action: DevToolsAction.Rename,
      path: "/repo/a.ts",
      newName: "updatedName",
    } as const;

    expect(() => buildClientRequest({ ...base, line: 1.5, character: 1 })).toThrow(
      "rename requires positive integer line and character values.",
    );
    expect(() => buildClientRequest({ ...base, line: 1, character: 0 })).toThrow(
      "rename requires positive integer line and character values.",
    );
  });

  it("rejects a missing or empty rename target name", () => {
    const params = {
      action: DevToolsAction.Rename,
      path: "/repo/a.ts",
      line: 1,
      character: 1,
    } as const;

    expect(() => buildClientRequest(params)).toThrow("rename requires a non-empty newName.");
    expect(() => buildClientRequest({ ...params, newName: "   " })).toThrow(
      "rename requires a non-empty newName.",
    );
  });

  it("requires a path or query for symbols", () => {
    expect(() => buildClientRequest({ action: DevToolsAction.Symbols })).toThrow(
      "symbols requires a path or query.",
    );
    expect(() => buildClientRequest({ action: DevToolsAction.Symbols, query: "   " })).toThrow(
      "symbols requires a path or query.",
    );
  });

  it("rejects multi-path requests for single-path actions", () => {
    expect(() =>
      buildClientRequest({
        action: DevToolsAction.References,
        path: ["/repo/a.ts", "/repo/b.ts"],
      }),
    ).toThrow("references requires one path. 2 paths were provided.");

    expect(() =>
      buildClientRequest({
        action: DevToolsAction.Symbols,
        path: ["/repo/a.ts", "/repo/b.ts"],
      }),
    ).toThrow("symbols requires one path. 2 paths were provided.");
  });

  it("ignores path data for status", () => {
    expect(buildClientRequest({ action: DevToolsAction.Status, path: "/repo/a.ts" })).toEqual({
      action: "status",
    });
  });
});
