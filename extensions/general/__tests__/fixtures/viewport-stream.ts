import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";

const answer = [
  { lines: ["Answer begins.", "Pause at this line."] },
  { gate: "continue-answer", lines: ["Below the pause.", "Answer continues."] },
  { gate: "extend-answer", lines: Array.from({ length: 54 }, (_, i) => `Answer detail ${i + 1}.`) },
  { gate: "settle-answer", lines: ["Final answer line."] },
];

const waitForFile = (name: string) => `while [ ! -e ${name} ]; do sleep .05; done`;
const print = (...lines: string[]) =>
  `printf '%s\\n' ${lines.map((line) => `'${line}'`).join(" ")}`;
const bash = (phase: string, ...commands: string[]) =>
  fauxAssistantMessage(
    fauxToolCall("bash", { command: [`phase=${phase}`, ...commands].join("; "), timeout: 20 }),
    { stopReason: "toolUse" },
  );

export default function viewportFixture(pi: ExtensionAPI): void {
  const faux = fauxProvider({ provider: "viewport-fixture", models: [{ id: "preview" }] });
  faux.setResponses([
    bash(
      "scan",
      print("Scan line 1."),
      waitForFile("fill-scan"),
      print(...Array.from({ length: 23 }, (_, i) => `Scan line ${i + 2}.`)),
      waitForFile("finish-scan"),
    ),
    fauxAssistantMessage(
      fauxToolCall("codemode", {
        code: `await tools.bash({ command: ${JSON.stringify(waitForFile("finish-validation"))}, timeout: 20 }); text("Validation finished.");`,
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(answer.map(({ lines }) => fauxText(lines.join("\n\n")))),
    fauxAssistantMessage("Follow-up answer."),
  ]);
  pi.registerProvider(faux.provider);

  // Pi awaits this event before displaying the next block; the provider still owns the stream.
  pi.on("message_update", async ({ assistantMessageEvent: event }, ctx) => {
    const gate = event.type === "text_start" && answer[event.contentIndex]?.gate;
    if (!gate) return;
    while (!existsSync(join(ctx.cwd, gate)))
      await setTimeout(20, undefined, { signal: ctx.signal });
  });
  let turns = 0;
  pi.on("agent_end", (_event, ctx) => {
    ctx.ui.setStatus("viewport-fixture", ++turns === 1 ? "Fixture settled" : "Follow-up settled");
  });
}
