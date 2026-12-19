import type {
  BeforeAgentStartEvent,
  ExtensionAPI,
  NormalizedBuildSystemPromptOptions,
} from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as SystemGuidance from "../system-guidance";

const SYSTEM_TEMPLATE_PATH = fileURLToPath(
  new URL("../../../../setup/templates/SYSTEM.md", import.meta.url),
);

const SAMPLE_CUSTOM_PROMPT = [
  "You work with the user in pi.",
  "",
  "{{tools}}",
  "",
  "<pi_docs>",
  "Docs under `{{pi_package_dir}}`.",
  "</pi_docs>",
].join("\n");

const DEFAULT_SNIPPETS: Record<string, string> = {
  read: "Read file contents",
  edit: "Make surgical edits to files",
  write: "Create or overwrite files",
  bash: "Execute bash commands",
  codemode: "Run JavaScript in a sandbox with access to tools",
};

function makeOptions(
  overrides: Partial<NormalizedBuildSystemPromptOptions> = {},
): NormalizedBuildSystemPromptOptions {
  return {
    customPrompt: SAMPLE_CUSTOM_PROMPT,
    selectedTools: ["read", "edit", "write", "bash", "codemode"],
    hiddenTools: [],
    toolSnippets: { ...DEFAULT_SNIPPETS },
    toolGuidelines: {},
    promptGuidelines: [],
    appendSystemPrompt: "",
    sections: {},
    cwd: "/tmp/project",
    contextFiles: [],
    skills: [],
    ...overrides,
  };
}

function bindBeforeAgentStart(): (event: BeforeAgentStartEvent) => void {
  let handler: ((event: BeforeAgentStartEvent) => void) | undefined;
  const pi: Pick<ExtensionAPI, "on"> = {
    on(event: string, candidate: unknown) {
      if (event === "before_agent_start") {
        handler = candidate as (event: BeforeAgentStartEvent) => void;
      }
      return () => {};
    },
  } as Pick<ExtensionAPI, "on">;
  SystemGuidance.bindSystemGuidance(pi);
  expect(handler).toBeTypeOf("function");
  return handler!;
}

describe("system-guidance", () => {
  it("strips managed-block markers without trimming unmarked context indentation and drops empty files", () => {
    const beforeAgentStart = bindBeforeAgentStart();
    const options = makeOptions({
      customPrompt: `<!-- pi-env:system:start -->\n${SAMPLE_CUSTOM_PROMPT}\n<!-- pi-env:system:end -->\n`,
      appendSystemPrompt:
        "Personal note.\n\n<!-- pi-env:append-system:start -->\nShared rule.\n<!-- pi-env:append-system:end -->\n",
      contextFiles: [
        {
          path: "/home/user/.pi/agent/AGENTS.md",
          content:
            "Header.\n\n<!-- pi-env:atuin-guidelines:start -->\nSearch Atuin.\n<!-- pi-env:atuin-guidelines:end -->\n",
        },
        {
          path: "/tmp/project/AGENTS.md",
          content: "    Indented unmarked rule.\n",
        },
        {
          path: "/home/user/.pi/agent/EMPTY.md",
          content: "<!-- pi-env:retired:start -->\n   \n<!-- pi-env:retired:end -->\n",
        },
      ],
    });

    beforeAgentStart({
      type: "before_agent_start",
      prompt: "hi",
      systemPromptOptions: options,
    } as BeforeAgentStartEvent);

    expect(options.customPrompt).not.toContain("<!-- pi-env:");
    expect(options.appendSystemPrompt).toBe("Personal note.\n\nShared rule.");
    expect(options.contextFiles).toEqual([
      {
        path: "/home/user/.pi/agent/AGENTS.md",
        content: "Header.\n\nSearch Atuin.\n",
      },
      {
        path: "/tmp/project/AGENTS.md",
        content: "    Indented unmarked rule.\n",
      },
    ]);
  });

  it("derives <tools> bullets from Pi toolSnippets for restricted read-only subagents", () => {
    const readOnly = SystemGuidance.applyToolsSection(
      SAMPLE_CUSTOM_PROMPT,
      makeOptions({ selectedTools: ["read"] }),
    );
    expect(readOnly).toContain("<tools>\n- read: Read file contents\n</tools>");
    expect(readOnly).not.toMatch(/\b(edit|write|bash|codemode)\b/);

    const readAndBash = SystemGuidance.applyToolsSection(
      SAMPLE_CUSTOM_PROMPT,
      makeOptions({ selectedTools: ["read", "bash"] }),
    );
    expect(readAndBash).toContain(
      "<tools>\n- read: Read file contents\n- bash: Execute bash commands\n</tools>",
    );
    expect(readAndBash).not.toMatch(/\b(edit|write|codemode)\b/);
  });

  it("filters out hiddenTools and removes {{tools}} when no bullets remain", () => {
    const codemodeOnly = SystemGuidance.applyToolsSection(
      SAMPLE_CUSTOM_PROMPT,
      makeOptions({
        selectedTools: ["read", "edit", "write", "bash", "codemode"],
        hiddenTools: ["read", "edit", "write", "bash"],
      }),
    );
    expect(codemodeOnly).toContain(
      "<tools>\n- codemode: Run JavaScript in a sandbox with access to tools\n</tools>",
    );
    expect(codemodeOnly).not.toMatch(/\b(read|edit|write|bash)\b/);

    const noTools = SystemGuidance.applyToolsSection(
      SAMPLE_CUSTOM_PROMPT,
      makeOptions({ selectedTools: [], hiddenTools: [] }),
    );
    expect(noTools).not.toContain("<tools>");
    expect(noTools).not.toContain("{{tools}}");
    expect(noTools).toBe(
      "You work with the user in pi.\n\n<pi_docs>\nDocs under `{{pi_package_dir}}`.\n</pi_docs>",
    );
  });

  it("includes toolGuidelines and promptGuidelines for non-hidden tools including literal $& and $$", () => {
    const rendered = SystemGuidance.applyToolsSection(
      SAMPLE_CUSTOM_PROMPT,
      makeOptions({
        selectedTools: ["read", "notes", "hidden_custom"],
        hiddenTools: ["hidden_custom"],
        toolSnippets: {
          read: "Read file contents",
          hidden_custom: "Should not appear",
        },
        toolGuidelines: {
          read: ["Use read before editing files."],
          notes: [
            "Call index before mutating notes ($& and $$ literal).",
            "- Call index before mutating notes ($& and $$ literal).",
          ],
          hidden_custom: ["Hidden tool guideline must not appear."],
        },
        promptGuidelines: ["Preserve $$ and $& verbatim.", "  "],
      }),
    );

    expect(rendered).toContain(
      [
        "<tools>",
        "- read: Read file contents",
        "- Use read before editing files.",
        "- Call index before mutating notes ($& and $$ literal).",
        "- Preserve $$ and $& verbatim.",
        "</tools>",
      ].join("\n"),
    );
    expect(rendered).not.toContain("Should not appear");
    expect(rendered).not.toContain("Hidden tool guideline must not appear.");
  });

  it("leaves project-owned <tools> blocks and custom prompts without {{tools}} untouched", () => {
    const projectPrompt = [
      "Project custom system prompt.",
      "",
      "<tools>",
      "- Use project-specific tool workflow only.",
      "</tools>",
    ].join("\n");
    expect(
      SystemGuidance.applyToolsSection(projectPrompt, makeOptions({ selectedTools: ["read"] })),
    ).toBe(projectPrompt);

    const minimalPrompt = "Managed core prompt.\nDocs: /pi";
    expect(
      SystemGuidance.applyToolsSection(minimalPrompt, makeOptions({ selectedTools: ["read"] })),
    ).toBe(minimalPrompt);
  });

  it("expands the real setup/templates/SYSTEM.md template", () => {
    const template = readFileSync(SYSTEM_TEMPLATE_PATH, "utf8");
    const beforeAgentStart = bindBeforeAgentStart();
    const options = makeOptions({
      customPrompt: `<!-- pi-env:system:start -->\n${template}\n<!-- pi-env:system:end -->\n`,
      selectedTools: ["read", "edit", "write", "bash", "codemode"],
    });

    beforeAgentStart({
      type: "before_agent_start",
      prompt: "hi",
      systemPromptOptions: options,
    } as BeforeAgentStartEvent);

    expect(options.customPrompt).not.toContain("{{tools}}");
    expect(options.customPrompt).not.toContain("{{pi_package_dir}}");
    expect(options.customPrompt).not.toContain("<!-- pi-env:");
    expect(options.customPrompt).toContain(
      [
        "<tools>",
        "- read: Read file contents",
        "- edit: Make surgical edits to files",
        "- write: Create or overwrite files",
        "- bash: Execute bash commands",
        "- codemode: Run JavaScript in a sandbox with access to tools",
        "</tools>",
      ].join("\n"),
    );
  });
});
