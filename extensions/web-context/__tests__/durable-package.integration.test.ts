import { it } from "vitest";
import { runPortableToolPackageFixture } from "../../../src/testing/portable-tool-package";

it("runs a rebundled web_fetch contract through a headless Durable host", async () => {
  await runPortableToolPackageFixture({
    extension: "web-context",
    factory: "createWebFetchContract",
    fixture: new URL("./fixtures/durable-host.ts", import.meta.url),
  });
}, 20_000);
