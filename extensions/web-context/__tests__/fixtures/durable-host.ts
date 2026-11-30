import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  createRegistry,
  defineExtension,
  Harness,
  MemoryStorage,
  ToolResultEntry,
} from "@earendil-works/pi-durable";
import type { toDurableTool as adapt } from "../../../_shared/pi-durable-contract";
import type { createWebFetchContract as createContract } from "../../contract";

const require = createRequire(import.meta.url);
for (const name of ["pi-coding-agent", "pi-tui"]) {
  assert.throws(() => require.resolve(`@earendil-works/${name}`), { code: "MODULE_NOT_FOUND" });
}
const { createWebFetchContract, toDurableTool } = require("./plugin.cjs") as {
  createWebFetchContract: typeof createContract;
  toDurableTool: typeof adapt;
};

const url = "https://example.test/docs";
const html = "<nav>skip me</nav><p>Useful <b>text</b>.</p>";
let requests = 0;
const tool = createWebFetchContract(async (input, init) => {
  assert.equal(input.href, url);
  assert.ok(init?.signal instanceof AbortSignal);
  requests++;
  const response = new Response(html, { headers: { "content-type": "text/html" } });
  Object.defineProperty(response, "url", { value: url });
  return response;
});
const registry = createRegistry();
registry.install(
  defineExtension({
    name: "fixture.web-fetch",
    tools: [toDurableTool(tool, { replay: "safe" })],
  }),
);

const models = createModels();
const faux = fauxProvider();
models.setProvider(faux.provider);
faux.setResponses([
  fauxAssistantMessage(fauxToolCall("web_fetch", { url }), { stopReason: "toolUse" }),
  fauxAssistantMessage("done"),
]);
const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
try {
  const root = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
  });
  const settled = await (
    await root.submit({ type: "input", content: "fetch the docs" }, context)
  ).wait(context);
  assert.equal(settled.status, "done");
  const { items } = await root.entries({}, 100, undefined, context);
  const result = items.find(ToolResultEntry.is)?.model?.[0];
  assert.ok(result?.role === "toolResult");
  assert.equal(result.isError, false);
  assert.deepEqual(result.content, [
    {
      type: "text",
      text: `URL: ${url}\nStatus: 200\nContent-Type: text/html\nMode: text\nRaw-Bytes: 44\nOutput-Bytes: 12\nTruncated: false\nUseful text.`,
    },
  ]);
  assert.deepEqual(result.details, {
    text: "Useful text.",
    url,
    status: 200,
    contentType: "text/html",
    mode: "text",
    truncated: false,
    rawBytes: 44,
    outputBytes: 12,
  });
  assert.equal(requests, 1);
} finally {
  await harness.close(context);
}
