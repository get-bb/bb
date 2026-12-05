// agents: the one line a group of work reads as in the transcript, after bb's timeline headers:
// what happened, in words ("Edited theme.css, Sidebar.tsx and 1 more", "Ran 3 commands", "Read
// 9 files", "Searched the web"), with the files named so they can be opened.
import {
  commandsLabel,
  summarizeToolGroup,
  toolGroupAction,
  type ToolGroupAction,
} from "~/model/work-log/presentation";
import { collectToolFilePaths } from "@bb-box/agents-shared/toolActivity";
import { workLogEntryIsToolLike, type WorkLogEntry } from "../../session-logic";

/** How many files a headline names before "and N more". */
const NAMED_FILES = 2;

export interface WorkHeadline {
  /** The action the line leads with; it picks the icon. */
  readonly action: ToolGroupAction | "reasoning";
  /** Words before the files ("Edited", "Read"), or the whole phrase when no file is named. */
  readonly verb: string;
  /** Paths of the files named, as the tools gave them. */
  readonly files: ReadonlyArray<string>;
  /** Files changed or read beyond the ones named. */
  readonly moreFiles: number;
  /** A second, shorter phrase for the next kind of work ("ran 3 commands"), if any. */
  readonly then: string | null;
  /** The whole line as text, for labels and comparison. */
  readonly text: string;
}

const ACTION_ORDER: ReadonlyArray<ToolGroupAction> = [
  "edit",
  "command",
  "read",
  "code-search",
  "search",
  "thread-create",
  "other",
  "update",
];

function entryPaths(entry: WorkLogEntry): ReadonlyArray<string> {
  if (entry.changedFiles && entry.changedFiles.length > 0)
    return entry.changedFiles;
  const structured = entry.structuredPayload;
  if (structured?.type === "dynamic_tool") {
    const paths = collectToolFilePaths({ input: structured.input });
    if (paths.length > 0) return paths;
  }
  const data =
    entry.toolData !== null &&
    typeof entry.toolData === "object" &&
    !Array.isArray(entry.toolData)
      ? (entry.toolData as Record<string, unknown>)
      : undefined;
  return collectToolFilePaths(data);
}

function uniquePaths(entries: ReadonlyArray<WorkLogEntry>): {
  paths: string[];
  unnamed: number;
} {
  const paths: string[] = [];
  const seen = new Set<string>();
  let unnamed = 0;
  for (const entry of entries) {
    const entryFiles = entryPaths(entry);
    if (entryFiles.length === 0) unnamed += 1;
    for (const path of entryFiles) {
      if (seen.has(path)) continue;
      seen.add(path);
      paths.push(path);
    }
  }
  return { paths, unnamed };
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The phrase for one kind of work; `lead` phrases may name files, the second one counts. */
function phrase(
  action: ToolGroupAction,
  entries: ReadonlyArray<WorkLogEntry>,
  lead: boolean,
): { verb: string; files: string[]; moreFiles: number } {
  const counted = (verb: string) => ({ verb, files: [], moreFiles: 0 });
  switch (action) {
    case "edit":
    case "read": {
      const verb = action === "edit" ? "Edited" : "Read";
      const { paths, unnamed } = uniquePaths(entries);
      const total = paths.length + unnamed;
      if (!lead || paths.length === 0)
        return counted(`${verb} ${plural(total, "file", "files")}`);
      const files = paths.slice(0, NAMED_FILES);
      return { verb, files, moreFiles: total - files.length };
    }
    case "command":
      // agents: a command that did nothing is not counted as run.
      return counted(commandsLabel(entries));
    case "search":
      return counted("Searched the web");
    case "code-search":
      return counted("Searched code");
    default:
      return counted(summarizeToolGroup(entries).summary);
  }
}

function basename(path: string): string {
  return path.split(/[\\/]/).findLast((part) => part.length > 0) ?? path;
}

function filesText(files: ReadonlyArray<string>, moreFiles: number): string {
  const names = files.map(basename);
  if (moreFiles > 0) return `${names.join(", ")} and ${moreFiles} more`;
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The line a group of work entries reads as, or null when there is nothing to say. */
export function describeWork(
  entries: ReadonlyArray<WorkLogEntry>,
): WorkHeadline | null {
  if (entries.length === 0) return null;
  const tools = entries.filter((entry) => entry.itemType !== "reasoning");
  if (tools.length === 0) {
    return {
      action: "reasoning",
      verb: "Thought",
      files: [],
      moreFiles: 0,
      then: null,
      text: "Thought",
    };
  }
  const byAction = new Map<ToolGroupAction, WorkLogEntry[]>();
  for (const entry of tools) {
    const action = toolGroupAction(entry);
    // Notes and updates between tools are not work of their own.
    if (
      action === "update" &&
      !workLogEntryIsToolLike(entry) &&
      tools.length > 1
    )
      continue;
    const list = byAction.get(action);
    if (list) list.push(entry);
    else byAction.set(action, [entry]);
  }
  const actions = ACTION_ORDER.filter((action) => byAction.has(action));
  const first = actions[0];
  if (first === undefined) return null;
  const lead = phrase(first, byAction.get(first)!, true);
  const second = actions[1];
  const thenPhrase =
    second === undefined
      ? null
      : phrase(second, byAction.get(second)!, false).verb;
  const then = thenPhrase
    ? thenPhrase.charAt(0).toLowerCase() + thenPhrase.slice(1)
    : null;
  const named =
    lead.files.length > 0 ? ` ${filesText(lead.files, lead.moreFiles)}` : "";
  return {
    action: first,
    verb: lead.verb,
    files: lead.files,
    moreFiles: lead.moreFiles,
    then,
    text: `${lead.verb}${named}${then ? `, ${then}` : ""}`,
  };
}

export function workHeadlinesEqual(
  a: WorkHeadline | undefined,
  b: WorkHeadline | undefined,
) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.text === b.text &&
    a.action === b.action &&
    a.files.length === b.files.length &&
    a.files.every((file, index) => file === b.files[index])
  );
}

export function workHeadlineBasename(path: string): string {
  return basename(path);
}
