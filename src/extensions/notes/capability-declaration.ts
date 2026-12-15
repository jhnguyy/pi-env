import { localDate, requireIsoDate } from "./collection-policy";
import { NotesProviderError } from "./domain";

export const CAPABILITY_DECLARATION_PATH = "_meta/capabilities.md";
const MAX_DECLARATION_BYTES = 16_384;
const SEGMENT = /^[a-zA-Z0-9_-]{1,80}$/;
const ACTIONS = ["list", "read", "write", "edit"] as const;
type Action = (typeof ACTIONS)[number];
type DateFormat = "YYYY/MM/DD" | "YYYY-MM-DD";
type Shortcut = { kind: "date"; offset: number } | { kind: "file" | "directory"; path: string };
interface Folder {
  root: string;
  actions: Action[];
  shortcuts: Map<string, Shortcut>;
  dateFormat?: DateFormat;
  template?: string;
}

function configurationError(message: string): NotesProviderError {
  return new NotesProviderError({ code: "invalid-provider", message });
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validPath(path: string, file: boolean, allowKey = false): boolean {
  const relative = file && path.endsWith(".md") ? path.slice(0, -3) : path;
  return (
    (!file || relative !== path) &&
    relative.split("/").every((part) => SEGMENT.test(part) || (allowKey && part === "{key}"))
  );
}

function invalid(): NotesProviderError {
  return configurationError(
    `Missing or invalid vault declaration: ${CAPABILITY_DECLARATION_PATH}.`,
  );
}

function parseShortcut(value: unknown, hasDateFormat: boolean): Shortcut {
  if (!object(value)) throw invalid();
  const { kind, offset, path } = value;
  if (
    kind === "date" &&
    hasDateFormat &&
    typeof offset === "number" &&
    Number.isInteger(offset) &&
    Math.abs(offset) <= 366
  ) {
    return { kind, offset };
  }
  if (
    (kind === "file" || kind === "directory") &&
    typeof path === "string" &&
    validPath(path, kind === "file", true)
  ) {
    return { kind, path };
  }
  throw invalid();
}

function isAction(value: unknown): value is Action {
  return ACTIONS.some((action) => action === value);
}

function validRoot(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 240 &&
    validPath(value, false) &&
    value.split("/")[0].toLowerCase() !== "_meta"
  );
}

function validTemplate(value: unknown): value is string | undefined {
  return (
    value === undefined ||
    (typeof value === "string" && value.startsWith("_meta/templates/") && validPath(value, true))
  );
}

function parseFolder(value: unknown): Folder {
  if (!object(value)) throw invalid();
  const { root, actions, shortcuts, template, dateFormat } = value;
  if (
    !validRoot(root) ||
    !Array.isArray(actions) ||
    actions.length === 0 ||
    !actions.every(isAction) ||
    new Set(actions).size !== actions.length ||
    !object(shortcuts) ||
    (dateFormat !== undefined && dateFormat !== "YYYY/MM/DD" && dateFormat !== "YYYY-MM-DD") ||
    !validTemplate(template)
  )
    throw invalid();
  return {
    root,
    actions,
    template,
    dateFormat,
    shortcuts: new Map(
      Object.entries(shortcuts).map(([name, shortcut]) => {
        if (!SEGMENT.test(name)) throw invalid();
        return [name, parseShortcut(shortcut, dateFormat !== undefined)];
      }),
    ),
  };
}

export function parseCapabilityDeclaration(markdown: string | undefined) {
  if (markdown === undefined || Buffer.byteLength(markdown) > MAX_DECLARATION_BYTES)
    throw invalid();
  const blocks = [...markdown.matchAll(/^```json[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)];
  if (blocks.length !== 1) throw invalid();
  let value: unknown;
  try {
    value = JSON.parse(blocks[0][1]);
  } catch {
    throw invalid();
  }
  if (!object(value) || value.version !== 1 || !object(value.folders)) throw invalid();
  return new Map(
    Object.entries(value.folders).map(([name, folder]) => {
      if (!SEGMENT.test(name)) throw invalid();
      return [name, parseFolder(folder)];
    }),
  );
}

type Capabilities = ReturnType<typeof parseCapabilityDeclaration>;

function requireFolder(capabilities: Capabilities, name: string): Folder {
  const folder = capabilities.get(name);
  if (!folder)
    throw configurationError(
      `This vault does not declare folder ${name} in ${CAPABILITY_DECLARATION_PATH}.`,
    );
  return folder;
}

function supportsAction(folder: Folder, shortcut: Shortcut, action: Action): boolean {
  return (
    folder.actions.includes(action) &&
    (shortcut.kind === "directory" ? action === "list" : action !== "list")
  );
}

function requiresKey(shortcut: Shortcut): boolean {
  return shortcut.kind !== "date" && shortcut.path.includes("{key}");
}

export function describeCapabilities(capabilities: Capabilities, name?: string) {
  if (name === undefined) return { folders: [...capabilities.keys()] };
  const folder = requireFolder(capabilities, name);
  return {
    folder: name,
    shortcuts: [...folder.shortcuts].map(([shortcut, definition]) => ({
      shortcut,
      actions: folder.actions.filter((action) => supportsAction(folder, definition, action)),
      requiresKey: requiresKey(definition),
    })),
  };
}

function dateLayout(folder: Folder) {
  const { root, dateFormat } = folder;
  if (dateFormat === undefined) throw invalid();
  const prefix = `${root}/`;
  const pattern =
    dateFormat === "YYYY/MM/DD"
      ? /^(\d{4})\/(\d{2})\/(\d{2})\.md$/
      : /^(\d{4})-(\d{2})-(\d{2})\.md$/;
  return {
    prefix,
    format: dateFormat,
    pathForDate(date: string) {
      const iso = requireIsoDate(date);
      return `${prefix}${dateFormat === "YYYY/MM/DD" ? iso.replaceAll("-", "/") : iso}.md`;
    },
    dateFromPath(path: string) {
      if (!path.startsWith(prefix)) return undefined;
      const match = pattern.exec(path.slice(prefix.length));
      if (!match) return undefined;
      try {
        return requireIsoDate(`${match[1]}-${match[2]}-${match[3]}`);
      } catch {
        return undefined;
      }
    },
  };
}

function requireShortcut(capabilities: Capabilities, name: string, alias: string, action: Action) {
  const folder = requireFolder(capabilities, name);
  const shortcut = folder.shortcuts.get(alias);
  if (!shortcut || !supportsAction(folder, shortcut, action)) {
    throw configurationError(`Folder ${name} does not declare ${action} for shortcut ${alias}.`);
  }
  return { folder, shortcut };
}

export function requireDateLayout(
  capabilities: Capabilities,
  name: string,
  alias: string,
  action: "read" | "write",
) {
  const { folder, shortcut } = requireShortcut(capabilities, name, alias, action);
  if (shortcut.kind !== "date" || shortcut.offset !== 0) {
    throw configurationError(
      `Folder ${name} must declare ${alias} as a zero-offset date shortcut.`,
    );
  }
  return dateLayout(folder);
}

export function resolveCapability(
  capabilities: Capabilities,
  name: string,
  alias: string,
  action: Action,
  key: string | undefined,
  now: Date,
) {
  const { folder, shortcut } = requireShortcut(capabilities, name, alias, action);
  let path: string;
  if (shortcut.kind === "date") {
    if (key !== undefined) throw configurationError(`Shortcut ${alias} does not accept a key.`);
    const date = new Date(now);
    date.setDate(date.getDate() + shortcut.offset);
    path = dateLayout(folder).pathForDate(localDate(date));
  } else {
    const needsKey = requiresKey(shortcut);
    if (needsKey ? key === undefined || !SEGMENT.test(key) : key !== undefined) {
      throw configurationError(
        `Shortcut ${alias} ${needsKey ? "requires a single path segment as its key" : "does not accept a key"}.`,
      );
    }
    path = `${folder.root}/${shortcut.path.replaceAll("{key}", key ?? "")}`;
  }
  return { path, template: folder.template };
}
