import { describe, expect, it, vi } from "vitest";
import { bindOnePasswordBroker } from "../onepassword-broker";
import * as AgentTools from "../../../packages/pi/tool-adapter/agent-tools";

type Block = { onePasswordBroker?: boolean };

function installsBroker(global: Block, effective: Block): boolean {
  const install = vi.fn();
  let onSessionStart: (() => void) | undefined;
  bindOnePasswordBroker(
    {
      // SAFETY: Pi's Settings type omits extension blocks, which Pi preserves at runtime.
      getSettings: () => ({ general: effective }) as never,
      on(event: string, handler: unknown) {
        if (event === AgentTools.PiEvent.SessionStart) onSessionStart = handler as () => void;
        return () => {};
      },
    },
    install,
    {
      globalSettingsPath: () => "settings.json",
      readFile: () => JSON.stringify({ general: global }),
    },
  );
  onSessionStart!();
  return install.mock.calls.length > 0;
}

describe("1Password broker setting", () => {
  it("installs the broker when no setting turns it off", () => {
    expect(installsBroker({}, {})).toBe(true);
  });

  it("keeps the broker off when the user turns it off, whatever the project says", () => {
    expect(installsBroker({ onePasswordBroker: false }, { onePasswordBroker: true })).toBe(false);
  });

  it("keeps the broker off when the project turns it off", () => {
    expect(installsBroker({}, { onePasswordBroker: false })).toBe(false);
  });
});
