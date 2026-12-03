import { describe, expect, it } from "vitest";
import { formatResult } from "../action-presentation";
import type { DiagnosticsResult } from "../protocol";

const position = { path: "/a.ts", line: 5, character: 3 };
const cleanDiagnostics: DiagnosticsResult = {
  action: "diagnostics",
  path: "/a.ts",
  errorCount: 0,
  warnCount: 0,
  items: [],
};
const error = {
  line: 5,
  character: 3,
  severity: "error",
  code: "TS2339",
  message: "Missing prop.",
} as const;
const warning = {
  line: 8,
  character: 1,
  severity: "warning",
  code: "TS7017",
  message: "Any type.",
} as const;

const a = { relativePath: "src/a.ts", absolutePath: "/project/src/a.ts", line: 12 };
const b = { relativePath: "src/b.ts", absolutePath: "/project/src/b.ts", line: 5 };
const locations = [
  { ...a, body: "type A = string;", truncatedLines: 3 },
  { ...b, body: "type A = number;" },
];
const noItems = { total: 0, items: [], truncated: false };
const call = { ...a, name: "main", kind: "function", content: "doStuff(args)" };

describe("Dev Tools model-facing results", () => {
  it("distinguishes clean, error-only, warning-only, and mixed diagnostics", () => {
    const diagnostics = cleanDiagnostics;
    expect(formatResult(diagnostics)).toBe("no errors");
    expect(formatResult({ ...diagnostics, errorCount: 1, items: [error] })).toBe(
      "1 error\nL5:3 E TS2339 Missing prop.",
    );
    expect(formatResult({ ...diagnostics, warnCount: 1, items: [warning] })).toBe(
      "1 warning\nL8:1 W TS7017 Any type.",
    );
    expect(
      formatResult({ ...diagnostics, errorCount: 1, warnCount: 1, items: [error, warning] }),
    ).toBe("1 error, 1 warning\nL5:3 E TS2339 Missing prop.\nL8:1 W TS7017 Any type.");
  });

  it("formats bulk diagnostics by file and counts failures without listing clean files", () => {
    const diagnostics = cleanDiagnostics;
    expect(formatResult({ ...diagnostics, files: [diagnostics] })).toBe("no errors across 1 file");
    const result: DiagnosticsResult = {
      ...diagnostics,
      errorCount: 1,
      warnCount: 1,
      files: [
        diagnostics,
        { ...diagnostics, path: "/b.ts", errorCount: 1, items: [error] },
        { ...diagnostics, path: "/c.ts", warnCount: 1, items: [warning] },
      ],
      fileErrors: ["/missing.ts: File not found"],
    };
    expect(formatResult(result)).toBe(
      "1 error, 1 warning, 1 failed across 4 files\n/b.ts:\n  L5:3 E TS2339 Missing prop.\n/c.ts:\n  L8:1 W TS7017 Any type.\nFAILED: /missing.ts: File not found",
    );
  });

  it("formats hover signatures with optional documentation", () => {
    const hover = {
      ...position,
      action: "hover",
      signature: "(property) User.name: string",
    } as const;
    expect(formatResult(hover)).toBe("(property) User.name: string");
    expect(formatResult({ ...hover, docs: "Display name." })).toBe(
      "(property) User.name: string\n\nDisplay name.",
    );
  });

  it("retains separate definition and implementation locations and notes truncated bodies", () => {
    const definition = { ...position, action: "definition", locations: [] } as const;
    const implementation = { ...position, action: "implementation", locations: [] } as const;
    expect(formatResult({ ...definition, locations: [] })).toBe("No definition found");
    expect(formatResult({ ...implementation, locations: [] })).toBe("No implementations found");
    const body =
      "src/a.ts:12\ntype A = string;\n... (3 more lines)\n\nsrc/b.ts:5\ntype A = number;";
    expect(formatResult({ ...definition, locations })).toBe(body);
    expect(formatResult({ ...implementation, locations })).toBe(`2 implementations\n\n${body}`);
  });

  it("distinguishes empty, single, and truncated reference results", () => {
    const references = { ...position, ...noItems, action: "references" } as const;
    const items = [{ ...a, content: "greet(user);" }];
    expect(formatResult(references)).toBe("no references");
    expect(formatResult({ ...references, items, total: 1 })).toBe(
      "1 reference\nsrc/a.ts:12 greet(user);",
    );
    expect(formatResult({ ...references, items, total: 3, truncated: true })).toBe(
      "3 references\nsrc/a.ts:12 greet(user);\n... 2 more",
    );
  });

  it("reports total and per-file rename edit counts", () => {
    expect(
      formatResult({
        ...position,
        action: "rename",
        newName: "accountName",
        totalEdits: 3,
        files: [
          { ...a, editCount: 1 },
          { ...b, editCount: 2 },
        ],
      }),
    ).toBe("renamed to accountName: 3 edits across 2 files\nsrc/a.ts: 1 edit\nsrc/b.ts: 2 edits");
  });

  it("labels document symbols by line and workspace symbols by path", () => {
    const symbols = { action: "symbols", ...noItems } as const;
    expect(formatResult({ ...symbols, path: "/a.ts" })).toBe("no symbols");
    const property = { line: 2, name: "name", kind: "property", detail: "string" };
    expect(formatResult({ ...symbols, path: "/a.ts", items: [property], total: 1 })).toBe(
      "1 symbol\nL2 property name: string",
    );
    expect(
      formatResult({
        ...symbols,
        query: "User",
        items: [{ ...a, name: "User", kind: "interface" }],
        total: 1,
      }),
    ).toBe("1 symbol\nsrc/a.ts:12 interface User");
  });

  it("distinguishes callers from callees and reports omitted calls", () => {
    const incoming = {
      ...position,
      ...noItems,
      action: "incoming-calls",
      symbol: "doStuff",
    } as const;
    const outgoing = {
      ...position,
      ...noItems,
      action: "outgoing-calls",
      symbol: "doStuff",
    } as const;
    expect(formatResult(incoming)).toBe("no callers of doStuff");
    expect(formatResult(outgoing)).toBe("doStuff makes no calls");
    expect(formatResult({ ...incoming, items: [call], total: 3, truncated: true })).toBe(
      "3 callers of doStuff\nsrc/a.ts:12 function main — doStuff(args)\n... 2 more",
    );
    expect(formatResult({ ...outgoing, items: [call], total: 1 })).toBe(
      "doStuff calls 1 function\nsrc/a.ts:12 function main — doStuff(args)",
    );
  });
});
