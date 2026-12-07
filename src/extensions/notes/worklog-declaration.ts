import { requireIsoDate } from "./collection-policy";
import { NotesProviderError } from "./domain";

export const WORKLOG_DECLARATION_PATH = "_meta/capabilities.md";

function configurationError(message: string): NotesProviderError {
  return new NotesProviderError({ code: "invalid-provider", message });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseWorklogDeclaration(markdown: string | undefined) {
  const blocks =
    markdown === undefined
      ? []
      : [...markdown.matchAll(/^```json[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)];
  const invalid = () =>
    configurationError(`Missing or invalid vault declaration: ${WORKLOG_DECLARATION_PATH}.`);
  if (blocks.length !== 1) throw invalid();
  let declaration: unknown;
  try {
    declaration = JSON.parse(blocks[0][1]);
  } catch {
    throw invalid();
  }
  if (!isObject(declaration) || declaration.version !== 1) throw invalid();
  const worklog = declaration.worklog;
  if (worklog === undefined) {
    throw configurationError(`This vault does not declare Worklog in ${WORKLOG_DECLARATION_PATH}.`);
  }
  if (!isObject(worklog)) throw invalid();
  const { folder, format } = worklog;
  if (
    typeof folder !== "string" ||
    !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(folder) ||
    folder.split("/")[0].toLowerCase() === "_meta" ||
    (format !== "YYYY/MM/DD" && format !== "YYYY-MM-DD")
  ) {
    throw invalid();
  }
  const prefix = `${folder}/`;
  const pattern =
    format === "YYYY/MM/DD" ? /^(\d{4})\/(\d{2})\/(\d{2})\.md$/ : /^(\d{4})-(\d{2})-(\d{2})\.md$/;
  return {
    prefix,
    format,
    pathForDate(date: string) {
      const isoDate = requireIsoDate(date);
      return `${prefix}${format === "YYYY/MM/DD" ? isoDate.replaceAll("-", "/") : isoDate}.md`;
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
