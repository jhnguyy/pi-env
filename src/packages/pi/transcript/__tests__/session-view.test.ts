import { expect, it } from "vitest";
import { bindSessionView } from "../session-view";

it("reads the bound session live, keeps its last values after shutdown, and follows the next session", () => {
  const listeners = new Map<string, (event: unknown, ctx: unknown) => void>();
  let stale = false;
  let outputPad = 1;
  const view = bindSessionView({
    on: (event: string, handler: (event: unknown, ctx: unknown) => void) =>
      void listeners.set(event, handler),
    getSettings: () => {
      if (stale) throw new Error("stale pi");
      return { outputPad };
    },
  } as never);
  const session = (mode: string, expanded: () => boolean) => ({
    mode,
    get ui() {
      if (stale) throw new Error("stale ctx");
      return { getToolsExpanded: expanded };
    },
  });
  let expanded = false;
  const first = session("tui", () => expanded);
  listeners.get("session_start")?.({}, first);
  expect([view.interactive, view.toolsExpanded(), view.settings()]).toEqual([
    true,
    false,
    { outputPad: 1 },
  ]);
  expanded = true;
  outputPad = 0;
  expect([view.toolsExpanded(), view.settings()]).toEqual([true, { outputPad: 0 }]);

  listeners.get("session_shutdown")?.({}, first);
  stale = true;
  expect([view.interactive, view.toolsExpanded(), view.settings()]).toEqual([
    true,
    true,
    { outputPad: 0 },
  ]);

  stale = false;
  outputPad = 2;
  listeners.get("session_start")?.(
    {},
    session("print", () => true),
  );
  expect([view.interactive, view.toolsExpanded(), view.settings()]).toEqual([
    false,
    false,
    { outputPad: 2 },
  ]);
});

it("detaches from the session even when a shutdown read fails", () => {
  const listeners = new Map<string, (event: unknown, ctx: unknown) => void>();
  let stale = false;
  const view = bindSessionView({
    on: (event: string, handler: (event: unknown, ctx: unknown) => void) =>
      void listeners.set(event, handler),
    getSettings: () => {
      if (stale) throw new Error("stale pi");
      return { outputPad: 0 };
    },
  } as never);
  const ctx = {
    mode: "tui",
    ui: {
      getToolsExpanded: () => {
        throw new Error(stale ? "stale ctx" : "read failed");
      },
    },
  };
  listeners.get("session_start")?.({}, ctx);
  expect(() => listeners.get("session_shutdown")?.({}, ctx)).toThrow("read failed");
  stale = true;
  expect([view.toolsExpanded(), view.settings()]).toEqual([false, {}]);
});
