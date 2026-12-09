import { outputJson } from "../../command-result.js";
import { Command } from "commander";
import { PERSONAL_PROJECT_ID, type Thread } from "@bb/domain";
import { action } from "../../action.js";
import { createCliBbSdk } from "../../client.js";
import {
  describeWorkspace,
  resolveWorkspaceTarget,
  WORKSPACE_OPTION_HELP,
} from "./workspace.js";
import { resolveExplicitIdFlag } from "../../context-env.js";
import {
  columnWidths,
  printBorderlessTable,
  truncateCell,
} from "../../table.js";
import {
  collectOption,
  LIST_COMMAND_DEFAULT_LIMIT,
  parseNonNegativeIntegerOption,
  printListPageNotice,
} from "../helpers.js";
import {
  resolveMachineHostId,
  resolveMachineTargetOption,
} from "../machine.js";

interface ThreadListCommandOptions {
  environment?: string;
  machine?: string;
  host?: string;
  project?: string;
  parentThread?: string;
  thread: string[];
  archived?: boolean;
  includeArchived?: boolean;
  section?: string;
  unsectioned?: boolean;
  json?: boolean;
  includeHidden?: boolean;
  limit?: string;
  offset?: string;
  workspace?: string;
}

export function registerListCommand(
  parent: Command,
  getUrl: () => string,
): void {
  parent
    .command("sidebar-page")
    .description("Read one page of the Custom sidebar's unpinned thread trees")
    .option("--cursor <cursor>", "Continue from the previous page")
    .option("--limit <n>", "Root threads per page (default 50, max 100)")
    .option("--section <id>", "Read only roots in this custom section")
    .option("--unsectioned", "Read only roots outside custom sections")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (opts: {
          cursor?: string;
          limit?: string;
          section?: string;
          unsectioned?: boolean;
          json?: boolean;
        }) => {
          const sdk = createCliBbSdk(getUrl());
          const sectionId = resolveExplicitIdFlag({
            flagName: "--section",
            value: opts.section,
          });
          const limit = parseNonNegativeIntegerOption(opts.limit, "--limit");
          const page = await sdk.threads.sidebarPage({
            ...(opts.cursor === undefined ? {} : { cursor: opts.cursor }),
            ...(limit === undefined ? {} : { limit }),
            ...(sectionId === undefined ? {} : { sectionId }),
            ...(opts.unsectioned ? { unsectioned: true } : {}),
          });
          if (outputJson(opts, page)) return;
          if (page.threads.length === 0) {
            console.log("No threads found");
            return;
          }
          printThreadTable(page.threads, new Map());
          if (page.nextCursor !== null) {
            console.log("Next page cursor: " + page.nextCursor);
          }
        },
      ),
    );

  parent
    .command("list")
    .description("List threads")
    .option("--project <id>", "Filter by project ID (defaults to all projects)")
    .option("--environment <id>", "Filter by environment ID")
    .option(
      "--machine <id-or-name>",
      "Filter by machine ID or active machine name",
    )
    .option("--host <id-or-name>", "Alias for --machine")
    .option("--parent-thread <id>", "Filter by parent thread ID")
    .option(
      "--thread <id>",
      "Show only this thread ID, leaving out unknown or deleted IDs (repeatable, up to 200)",
      collectOption,
      [],
    )
    .option("--section <id>", "Filter by thread section ID")
    .option("--unsectioned", "Show only threads outside sections")
    .option("--archived", "Show only archived threads")
    .option("--include-archived", "Include archived threads")
    .option("--include-hidden", "Include hidden threads")
    .option(
      "--limit <n>",
      `At most this many threads (default ${LIST_COMMAND_DEFAULT_LIMIT})`,
    )
    .option("--offset <n>", "Skip this many threads")
    .option("--workspace <name>", WORKSPACE_OPTION_HELP)
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: ThreadListCommandOptions) => {
        const target = await resolveWorkspaceTarget(getUrl(), opts.workspace);
        const limit =
          parseNonNegativeIntegerOption(opts.limit, "--limit") ??
          LIST_COMMAND_DEFAULT_LIMIT;
        const offset = parseNonNegativeIntegerOption(opts.offset, "--offset");
        const sdk = createCliBbSdk(target.url);
        const projectId = resolveExplicitIdFlag({
          flagName: "--project flag",
          value: opts.project,
        });
        const parentThreadId = resolveExplicitIdFlag({
          flagName: "--parent-thread",
          value: opts.parentThread,
        });
        const threadIds = opts.thread.flatMap(
          (value) =>
            resolveExplicitIdFlag({ flagName: "--thread", value }) ?? [],
        );
        const environmentId = resolveExplicitIdFlag({
          flagName: "--environment",
          value: opts.environment,
        });
        const machineTarget = resolveMachineTargetOption(opts);
        const hostId =
          machineTarget === undefined
            ? undefined
            : machineTarget.trim().startsWith("host_")
              ? resolveExplicitIdFlag({
                  flagName: "--machine",
                  value: machineTarget,
                })
              : await resolveMachineHostId({
                  serverUrl: target.url,
                  target: machineTarget,
                });
        if (opts.archived && opts.includeArchived) {
          throw new Error("Cannot combine --archived with --include-archived.");
        }
        if (opts.section && opts.unsectioned) {
          throw new Error("Cannot combine --section with --unsectioned.");
        }
        const sectionId = resolveExplicitIdFlag({
          flagName: "--section",
          value: opts.section,
        });
        const archived = opts.archived
          ? true
          : opts.includeArchived || threadIds.length > 0
            ? undefined
            : false;
        const threads = await sdk.threads.list({
          ...(projectId ? { projectId } : {}),
          ...(environmentId ? { environmentId } : {}),
          ...(hostId ? { hostId } : {}),
          ...(parentThreadId ? { parentThreadId } : {}),
          ...(threadIds.length > 0 ? { threadIds } : {}),
          ...(archived === undefined ? {} : { archived }),
          ...(sectionId ? { sectionId } : {}),
          ...(opts.unsectioned ? { unsectioned: true } : {}),
          ...(opts.includeHidden ? { includeHidden: true } : {}),
          limit,
          ...(offset === undefined ? {} : { offset }),
        });
        if (outputJson(opts, threads)) return;
        if (threads.length === 0) {
          console.log("No threads found");
          return;
        }
        if (target.connection !== null) {
          console.log(describeWorkspace(target.connection));
        }
        const projects = await sdk.projects.list({ includePersonal: false });
        const projectNames = new Map(
          projects.map((project) => [project.id, project.name]),
        );
        printThreadTable(threads, projectNames);
        printListPageNotice({
          count: threads.length,
          limit,
          noun: "threads",
          offset,
        });
      }),
    );
}

const MAX_TITLE_WIDTH = 60;

function printThreadTable(
  threads: Thread[],
  projectNames: ReadonlyMap<string, string>,
): void {
  const rows = threads.map((thread) => [
    thread.id,
    truncateCell(formatThreadListTitle(thread), MAX_TITLE_WIDTH),
    formatThreadListProject(thread, projectNames),
    formatThreadListStatus(thread),
  ]);
  printBorderlessTable(
    {
      head: ["ID", "Title", "Project", "Status"],
      colWidths: columnWidths(rows, [4, 5, 7, 12]),
    },
    rows,
  );
}

function formatThreadListTitle(thread: Thread): string {
  const title = thread.title?.trim();
  if (title) return title;
  const fallback = thread.titleFallback?.trim();
  if (fallback) return fallback;
  return "-";
}

function formatThreadListProject(
  thread: Thread,
  projectNames: ReadonlyMap<string, string>,
): string {
  if (thread.projectId === PERSONAL_PROJECT_ID) return "-";
  return projectNames.get(thread.projectId) ?? thread.projectId;
}

function formatThreadListStatus(thread: Thread): string {
  const flags: string[] = [];
  if (thread.archivedAt !== null) {
    flags.push("archived");
  }
  if (thread.pinnedAt !== null) {
    flags.push("pinned");
  }
  if (flags.length === 0) {
    return thread.status;
  }
  return `${thread.status} (${flags.join(", ")})`;
}
