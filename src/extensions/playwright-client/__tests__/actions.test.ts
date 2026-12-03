// @ts-ignore - the extension-level inferred LSP project does not see root devDependencies; root tsc resolves vitest.
import { describe, expect, it, vi } from "vitest";
import { executeBrowserAction } from "../actions";

describe("executeBrowserAction", () => {
  it("returns screenshot image content inline", async () => {
    const browser = fakeBrowser({
      screenshot: vi.fn(async () => ({
        path: "/tmp/shot.png",
        data: "iVBORw0KGgo=",
        mimeType: "image/png" as const,
        title: "Example",
        url: "https://example.test/",
        target: "local",
      })),
    });

    const result = await executeBrowserAction(browser, "screenshot", "local", { fullPage: true });

    expect(browser.screenshot).toHaveBeenCalledWith("local", true);
    expect(result.text).toBe(
      "target: local\nscreenshot: /tmp/shot.png\nExample\nhttps://example.test/",
    );
    expect(result.content).toEqual([
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
    ]);
    expect(result.details).toMatchObject({
      action: "screenshot",
      path: "/tmp/shot.png",
      data: "iVBORw0KGgo=",
      mimeType: "image/png",
    });
  });

  it("maps the browser client's download result", async () => {
    const browser = fakeBrowser({
      download: vi.fn(async () => ({
        target: "local",
        title: "",
        url: "",
        locator: "text=Export",
        path: "/tmp/pi-browser-artifacts/downloads/export.csv",
        suggestedFilename: "export.csv",
      })),
    });

    const result = await executeBrowserAction(browser, "download", "local", {
      text: "Export",
      timeout: 12_000,
    });

    expect(browser.download).toHaveBeenCalledWith("local", { text: "Export", timeout: 12_000 });
    expect(result.text).toBe(
      "target: local\ndownload: /tmp/pi-browser-artifacts/downloads/export.csv\n(untitled)",
    );
    expect(result.details).toMatchObject({
      action: "download",
      locator: "text=Export",
      path: "/tmp/pi-browser-artifacts/downloads/export.csv",
      suggestedFilename: "export.csv",
    });
  });
});

function fakeBrowser(overrides: Record<string, unknown>) {
  return {
    cleanupAfterError: vi.fn(async () => undefined),
    ...overrides,
  } as any;
}
