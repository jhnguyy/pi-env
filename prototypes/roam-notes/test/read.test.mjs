import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, Workspace, until } from "@earendil-works/p4/v1";
import {
  TEST_MODEL_PROVIDER,
  owner,
  testHarness,
  testServer,
  within,
} from "@earendil-works/p4/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/p4/v1/worker";
import { reader, writer } from "../plugin.ts";

assert.ok(
  !Object.hasOwn(process.env, "ROAM_NOTES_URL") &&
    !Object.hasOwn(process.env, "ROAM_NOTES_TOKEN_FILE"),
  "Run in an unconfigured test environment",
);
const plugin = fileURLToPath(new URL("../", import.meta.url));

await test("Code Mode rejects mutations through the Notes reader", async () => {
  const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const harness = await testHarness(server, { plugins: [plugin] }, ctx);
    try {
      const principal = await owner(server, ctx);
      async function place(kind) {
        const thing = await server.host.root(
          async (context) => {
            const here = await context.get(Workspace, { workspace: harness.workspace });
            await until(
              here.state,
              () => here.makeThing !== undefined,
              within("make in session", context),
            );
            return (
              await here.makeThing(
                { kind: kind.name, name: "Notes", input: { disabled: [] } },
                context,
              )
            ).thing;
          },
          ctx,
          { principal },
        );
        await harness.held(
          thing,
          (held) => held.ref.granted.has("use"),
          within("Notes grant", ctx),
        );
      }
      async function call(name, args) {
        const code = `return await tools.workbench__notes__${name}(${JSON.stringify(args)});`;
        harness.respond([
          fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
          fauxAssistantMessage([fauxText("Done.")]),
        ]);
        assert.equal((await harness.ask("Use Notes.", ctx)).status, "done");
        const result = harness.results().at(-1);
        assert.equal(result.isError, true);
        return result.text;
      }
      assert.match(await call("reader__read", {}), /reader__read does not exist/);
      await place(reader);
      assert.match(await call("reader__read", { action: "delete" }), /action: unknown field/);
      const path = "wiki/example.md";
      const missing = /Configure ROAM_NOTES_URL/;
      assert.match(await call("reader__read", { path }), missing);
      assert.match(await call("reader__search", { query: "example" }), missing);
      assert.match(
        await call("writer__delete", { path, revision: "r1" }),
        /writer__delete does not exist/,
      );
      await place(writer);
      assert.match(
        await call("writer__delete", { path, revision: null }),
        /revision: expected at least 1 character/,
      );
      assert.match(await call("writer__delete", { path, revision: "r1" }), missing);
      assert.match(await call("writer__write", { path, revision: null, content: "new" }), missing);
      assert.match(
        await call("writer__edit", {
          path,
          revision: "r1",
          edits: [{ oldText: "a", newText: "b" }],
        }),
        missing,
      );
      assert.match(
        await call("writer__append", { path: "inbox", kind: "followup", text: "item" }),
        missing,
      );
    } finally {
      await harness.close(ctx);
    }
  } finally {
    await server.close(ctx);
  }
});
