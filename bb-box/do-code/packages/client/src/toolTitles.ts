// What a tool is called in the work log and in the banner over the composer. The web app
// titled a `dynamic_tool` row with the item's `title` and, without one, with the tool's raw name
// ("Ask_user"). The built-in plugins' tools are named here; any other (a connector's) is its
// name made readable.

/**
 * The tools of the built-in plugins that reach the timeline as a `dynamic_tool` row or a
 * titled one. `apps/server/test/tool-titles.test.ts` lists what the plugins really
 * register and fails for one that is not here, so a new tool is given a title on purpose.
 */
export const TOOL_TITLES: Readonly<Record<string, string>> = {
  // coding-tools and commands
  bash: "Command",
  background: "Background command",
  read: "Read a file",
  write: "Write a file",
  edit: "Edit a file",
  ls: "List a folder",
  grep: "Search files",
  find: "Find files",
  glob: "Find files",
  // ask, plans, keep-going
  ask_user: "Question",
  plan: "Plan",
  todo: "To-do list",
  progress: "Progress",
  // core: the tools described to the model only once it loads them
  load_tools: "Load tools",
  // what a thread knows and keeps
  memory: "Memory",
  places: "Places",
  search_history: "Search what was said",
  resources: "Resources",
  skill: "Skill",
  request_secret: "Secret request",
  connectors: "Connectors",
  // pages
  visual: "Visual",
  panel: "Panel",
  // other threads, times, machines
  subthread: "Subthread",
  schedule: "Schedule",
  machines: "Machines",
  save_attachment: "Saved attachment",
  // git, GitHub and the web
  commit: "Commit",
  worktree: "Worktree",
  push: "Push",
  pull_request: "Pull request",
  web_search: "Web search",
};

const own = (name: string): string | undefined =>
  Object.hasOwn(TOOL_TITLES, name) ? TOOL_TITLES[name] : undefined;

/** `some_tool-name` as words: "Some tool name". Letters are left as they were written. */
function words(name: string): string {
  const text = name.replace(/[_\-.\s]+/g, " ").trim();
  return text === "" ? "" : text[0]!.toUpperCase() + text.slice(1);
}

const text = (record: unknown, key: string): string | undefined => {
  if (record === null || typeof record !== "object" || Array.isArray(record))
    return undefined;
  const value = (record as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
};

/**
 * The tools of a bb box's own MCP server, in bb box's Do Code (apps/do-code/src/box-tools.ts),
 * titled by what they reach: the app by its name where the call's details carry it (`app`), else
 * by its API's, and the operation. "Call Jot: add", "Describe Jot: add", "List the box's APIs".
 * Each begins with a verb: the work log capitalizes a title's first letter, and an app's name
 * ("bb box") is kept as it is written.
 */
function boxToolTitle(
  name: string,
  args: unknown,
  details: unknown,
): string | undefined {
  if (name === "box_list_apis") return "List the box's APIs";
  if (name !== "box_describe_api" && name !== "box_call_operation")
    return undefined;
  const app = text(details, "app") ?? text(args, "api");
  const operation = text(args, "operation");
  if (name === "box_describe_api") {
    if (app === undefined) return "Describe an API";
    return operation === undefined
      ? `Describe ${app}`
      : `Describe ${app}: ${operation}`;
  }
  if (app === undefined) return "Call an app";
  return operation === undefined ? `Call ${app}` : `Call ${app}: ${operation}`;
}

/**
 * A tool's title: the table's for a built-in one, the box's tools' by the app and operation they
 * reach, else its name as words. A connector's tool is `<connector>__<tool>`
 * (`connectorToolName`), read as "Connector: Tool name".
 */
export function toolTitle(
  name: string,
  args?: unknown,
  details?: unknown,
): string | null {
  const trimmed = name.trim();
  if (trimmed === "") return null;
  const box = boxToolTitle(trimmed, args, details);
  if (box !== undefined) return box;
  const known = own(trimmed);
  if (known !== undefined) return known;
  const at = trimmed.indexOf("__");
  if (at > 0 && at + 2 < trimmed.length) {
    const [from, tool] = [
      words(trimmed.slice(0, at)),
      words(trimmed.slice(at + 2)),
    ];
    if (from !== "" && tool !== "") return `${from}: ${tool}`;
  }
  const read = words(trimmed);
  return read === "" ? null : read;
}
