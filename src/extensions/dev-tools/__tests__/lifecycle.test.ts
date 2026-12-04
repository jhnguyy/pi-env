import { describe, expect, it } from "vitest";
import { PiEvent } from "../../../packages/pi/tool-adapter/agent-tools";
import { registerDevToolsLifecycle } from "../lifecycle";

type Handler = (event?: any) => unknown;

describe("dev-tools lifecycle", () => {
  it("excludes saved post-edit feedback from model context while keeping other messages", async () => {
    const handlers = new Map<string, Handler>();
    registerDevToolsLifecycle({
      on(event: string, handler: Handler) {
        handlers.set(event, handler);
      },
    } as any);

    const user = { role: "user", content: "keep" };
    const other = { role: "custom", customType: "other-extension", content: "also keep" };
    const context = await handlers.get(PiEvent.Context)?.({
      messages: [
        user,
        { role: "custom", customType: "dev-tools-agent-end", content: "stale" },
        other,
      ],
    });

    expect(context).toEqual({ messages: [user, other] });
  });
});
