import { it } from "vitest";
import { runPortableToolPackageFixture } from "../../../src/testing/portable-tool-package";

it("loads the built Notes contract in a plugin bundle and in a headless Durable host", async () => {
  await runPortableToolPackageFixture({
    extension: "notes",
    factory: "createNotesContract",
    fixture: new URL("./fixtures/durable-host.ts", import.meta.url),
  });
}, 20_000);
