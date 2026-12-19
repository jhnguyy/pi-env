import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/p4/v1";
import { TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/p4/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/p4/v1/worker";

const plugin = fileURLToPath(new URL("../", import.meta.url));

test("Code Mode can read the fixture by path but cannot select a mutation", async () => {
  const server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const harness = await testHarness(server, { plugins: [plugin] }, ctx);
    try {
      for (const [args, isError, expected] of [
        [
          { path: "@wiki/example.md" },
          false,
          /\[Note path="wiki\/example\.md" revision="r1"\]\nRead-only fixture\./,
        ],
        [{ path: "wiki/example.md", action: "delete" }, true, /action: unknown field/],
      ]) {
        const code = `return await tools.fixture__notes__tools__read(${JSON.stringify(args)});`;
        harness.respond([
          fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
          fauxAssistantMessage([fauxText("Done.")]),
        ]);
        assert.equal((await harness.ask("Use the fixture.", ctx)).status, "done");
        const result = harness.results().at(-1);
        assert.equal(result.isError, isError);
        assert.match(result.text, expected);
      }
    } finally {
      await harness.close(ctx);
    }
  } finally {
    await server.close(ctx);
  }
});
