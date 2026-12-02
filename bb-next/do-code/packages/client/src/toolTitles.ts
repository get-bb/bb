// What a tool is called in the work log and in the banner over the composer. The web app
// titled a `dynamic_tool` row with the item's `title` and, without one, with the tool's raw name
// ("Ask_user"). The built-in plugins' tools are named here; any other (an installed plugin's, a
// connector's) is its name made readable.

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
  list_channels: "Channels",
  read_channel: "Read channel",
  resources: "Resources",
  skill: "Skill",
  extension: "Plugin",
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
}

const own = (name: string): string | undefined => (Object.hasOwn(TOOL_TITLES, name) ? TOOL_TITLES[name] : undefined)

/** `some_tool-name` as words: "Some tool name". Letters are left as they were written. */
function words(name: string): string {
  const text = name.replace(/[_\-.\s]+/g, " ").trim()
  return text === "" ? "" : text[0]!.toUpperCase() + text.slice(1)
}

/**
 * A tool's title: the table's for a built-in one, else its name as words. A connector's tool
 * is `<connector>__<tool>` (`connectorToolName`), read as "Connector: Tool name".
 */
export function toolTitle(name: string): string | null {
  const trimmed = name.trim()
  if (trimmed === "") return null
  const known = own(trimmed)
  if (known !== undefined) return known
  const at = trimmed.indexOf("__")
  if (at > 0 && at + 2 < trimmed.length) {
    const [from, tool] = [words(trimmed.slice(0, at)), words(trimmed.slice(at + 2))]
    if (from !== "" && tool !== "") return `${from}: ${tool}`
  }
  const read = words(trimmed)
  return read === "" ? null : read
}
