import {
  outputJson,
  printJsonResult,
  reportOperation,
} from "../command-result.js";
import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { Command } from "commander";
import {
  jsonValueSchema,
  permissionModeSchema,
  type JsonValue,
  type PermissionMode,
  type ProjectDefaultEnvironment,
  type ProjectDefaultModel,
  type ProjectSourceFolder,
} from "@bb/domain";
import type {
  CreateProjectSourceRequest,
  HostDiscoveredRepo,
  ProjectResponse,
  UpdateProjectSourceRequest,
} from "@bb/server-contract";
import { action } from "../action.js";
import { createCliBbSdk } from "../client.js";
import { resolveLocalHostId } from "../daemon.js";
import { columnWidths, printBorderlessTable } from "../table.js";
import { confirmDestructiveAction } from "./helpers.js";
import {
  resolveMachineEnvironmentRouting,
  resolveMachineHostId,
  resolveMachineTargetOption,
} from "./machine.js";

interface ProjectListCommandOptions {
  includePersonal?: boolean;
  json?: boolean;
}

interface ProjectDiscoverCommandOptions {
  host?: string;
  json?: boolean;
  machine?: string;
}

interface ProjectCreateCommandOptions {
  host?: string;
  machine?: string;
  name: string;
  root?: string;
  json?: boolean;
}

interface ProjectShowCommandOptions {
  json?: boolean;
}

interface ProjectHistoryCommandOptions {
  json?: boolean;
  limit?: string;
}

interface ProjectReorderCommandOptions {
  after?: string;
  before?: string;
  json?: boolean;
}

interface ProjectDiscoveryCommandOptions {
  environment?: string;
  host?: string;
  machine?: string;
  json?: boolean;
  limit?: string;
  provider?: string;
  query?: string;
}

function addProjectWorkspaceRoutingOptions(command: Command): Command {
  return command
    .option("--machine <id-or-name>", "Project source machine")
    .option("--host <id-or-name>", "Alias for --machine")
    .option(
      "--environment <id>",
      "Environment workspace (mutually exclusive with machine)",
    );
}

interface ProjectUpdateCommandOptions {
  name?: string;
  defaultProvider?: string;
  defaultModel?: string;
  defaultReasoningLevel?: string;
  clearDefaultModel?: boolean;
  defaultPermissionMode?: string;
  clearDefaultPermissionMode?: boolean;
  defaultEnvironment?: string;
  defaultEnvironmentInputs?: string;
  clearDefaultEnvironment?: boolean;
  json?: boolean;
}

interface ProjectDeleteCommandOptions {
  yes?: boolean;
  json?: boolean;
}

interface ProjectAttachmentUploadCommandOptions {
  clientFile: string;
  filename?: string;
  json?: boolean;
  mimeType?: string;
}

interface ProjectAttachmentDownloadCommandOptions {
  clientFile: string;
  json?: boolean;
}

interface ProjectSourceAddCommandOptions {
  clone?: boolean;
  default?: boolean;
  host?: string;
  json?: boolean;
  machine?: string;
  path?: string;
  remoteUrl?: string;
  targetPath?: string;
}

interface ProjectSourceUpdateCommandOptions {
  default?: boolean;
  json?: boolean;
  path?: string;
}

interface ProjectSourceDeleteCommandOptions {
  yes?: boolean;
  json?: boolean;
}

interface ProjectFolderCommandOptions {
  host?: string;
  json?: boolean;
  machine?: string;
}

interface ProjectSourceInputOptions {
  path?: string;
}

type ProjectSource = ProjectResponse["sources"][number];

function validateProjectSourceAddOptions(
  args: ProjectSourceAddCommandOptions,
): void {
  if (args.clone && args.path) {
    throw new Error("Cannot combine --clone with --path.");
  }
  if (!args.clone && (args.remoteUrl || args.targetPath)) {
    throw new Error("--remote-url and --target-path require --clone.");
  }
  if (!args.clone && !args.path) {
    throw new Error("Provide --path or --clone.");
  }
}

function buildProjectSourceAddRequest(
  args: ProjectSourceAddCommandOptions & { hostId: string },
): CreateProjectSourceRequest {
  if (args.clone) {
    return {
      hostId: args.hostId,
      type: "clone",
      ...(args.remoteUrl ? { remoteUrl: args.remoteUrl } : {}),
      ...(args.targetPath ? { targetPath: args.targetPath } : {}),
    };
  }
  if (!args.path) {
    throw new Error("Provide --path or --clone.");
  }
  return {
    hostId: args.hostId,
    path: args.path,
    type: "local_path",
  };
}

function buildProjectSourceFromOptions(
  args: ProjectSourceInputOptions & { hostId: string },
): Extract<CreateProjectSourceRequest, { type: "local_path" }> {
  if (args.path) {
    return {
      hostId: args.hostId,
      path: args.path,
      type: "local_path",
    };
  }
  throw new Error("Provide --path.");
}

async function resolveProjectSourceHostId(
  args: { host?: string; machine?: string },
  serverUrl: string,
): Promise<string> {
  const machineTarget = resolveMachineTargetOption(args);
  return machineTarget
    ? resolveMachineHostId({
        requireConnected: true,
        serverUrl,
        target: machineTarget,
      })
    : resolveLocalHostId();
}

function requireProjectSource(
  project: ProjectResponse,
  sourceId: string,
): ProjectSource {
  const source = project.sources.find((candidate) => candidate.id === sourceId);
  if (!source) {
    throw new Error(
      `Project source ${sourceId} not found on project ${project.id}.`,
    );
  }
  return source;
}

function buildProjectSourceUpdateRequest(
  source: ProjectSource,
  args: ProjectSourceUpdateCommandOptions,
): UpdateProjectSourceRequest {
  if (!args.path && !args.default) {
    throw new Error("Provide --path and/or --default.");
  }
  return {
    ...(args.default ? { isDefault: true } : {}),
    ...(args.path ? { path: args.path } : {}),
    type: source.type,
  };
}

async function resolveProjectFolderSource(
  sdk: ReturnType<typeof createCliBbSdk>,
  args: {
    opts: ProjectFolderCommandOptions;
    projectId: string;
    serverUrl: string;
  },
): Promise<ProjectSource> {
  const hostId = await resolveProjectSourceHostId(args.opts, args.serverUrl);
  const project = await sdk.projects.get({ projectId: args.projectId });
  const source = project.sources.find(
    (candidate) => candidate.hostId === hostId,
  );
  if (!source) {
    throw new Error(
      `Project ${project.id} has no checkout on machine ${hostId}. Add one with \`bb project source add\` first.`,
    );
  }
  return source;
}

async function resolveProjectFolder(
  sdk: ReturnType<typeof createCliBbSdk>,
  args: { pathOrId: string; projectId: string; sourceId: string },
): Promise<ProjectSourceFolder> {
  const folders = await sdk.projects.sources.experimental_folders.list({
    projectId: args.projectId,
    sourceId: args.sourceId,
  });
  const target = folders.find(
    (entry) =>
      entry.id === args.pathOrId ||
      entry.path === args.pathOrId.replace(/(?<=.)[\\/]+$/u, ""),
  );
  if (!target) {
    throw new Error(
      `Folder ${args.pathOrId} is not one of project ${args.projectId}'s folders on that machine.`,
    );
  }
  return target;
}

function getProjectDisplaySource(
  project: ProjectResponse,
): ProjectSource | undefined {
  return (
    project.sources.find((source) => source.isDefault) ?? project.sources[0]
  );
}

function printProjectSource(source: ProjectSource): void {
  const defaultMarker = source.isDefault ? " [default]" : "";
  console.log(`${source.id}  ${source.type}  ${source.path}${defaultMarker}`);
}

async function attachmentMimeType(
  clientPath: string,
  filename: string,
  explicitMimeType: string | undefined,
): Promise<string> {
  if (explicitMimeType !== undefined) {
    const normalized = explicitMimeType.trim();
    if (normalized.length === 0) {
      throw new Error("--mime-type must not be empty.");
    }
    return normalized;
  }
  const { default: mimeTypes } = await import("mime-types");
  const inferred = mimeTypes.lookup(filename) || mimeTypes.lookup(clientPath);
  return typeof inferred === "string" ? inferred : "application/octet-stream";
}

export function registerProjectCommands(
  program: Command,
  getUrl: () => string,
): void {
  const project = program
    .command("project")
    .description("Inspect and manage projects");
  const source = project
    .command("source")
    .description("Manage project sources");
  const folder = project
    .command("folder")
    .description(
      "Manage extra folders every thread of a project can read and write on a machine",
    );
  const attachment = project
    .command("attachment")
    .description("Upload and download server-managed project attachments");

  attachment
    .command("upload <id>")
    .description("Upload a file read from this CLI machine")
    .requiredOption(
      "--client-file <path>",
      "File path on this CLI machine (not the thread execution host)",
    )
    .option("--filename <name>", "Filename stored in attachment metadata")
    .option(
      "--mime-type <type>",
      "MIME type (inferred from filename by default)",
    )
    .option("--json", "Print the uploaded attachment DTO")
    .action(
      action(
        async (id: string, opts: ProjectAttachmentUploadCommandOptions) => {
          const filename = opts.filename ?? basename(opts.clientFile);
          if (filename.trim().length === 0) {
            throw new Error("Attachment filename must not be empty.");
          }
          const bytes = await readFile(opts.clientFile);
          const uploaded = await createCliBbSdk(
            getUrl(),
          ).projects.attachments.upload({
            clientFile: bytes,
            filename,
            mimeType: await attachmentMimeType(
              opts.clientFile,
              filename,
              opts.mimeType,
            ),
            projectId: id,
          });
          if (outputJson(opts, uploaded)) return;
          console.log(`Attachment uploaded: ${uploaded.path}`);
        },
      ),
    );

  attachment
    .command("download <id> <attachmentPath>")
    .description("Download an attachment to this CLI machine")
    .requiredOption(
      "--client-file <path>",
      "Destination path on this CLI machine",
    )
    .option("--json", "Print machine-readable download metadata")
    .action(
      action(
        async (
          id: string,
          attachmentPath: string,
          opts: ProjectAttachmentDownloadCommandOptions,
        ) => {
          const downloaded = await createCliBbSdk(
            getUrl(),
          ).projects.attachments.read({
            path: attachmentPath,
            projectId: id,
          });
          await writeFile(opts.clientFile, downloaded.bytes);
          const result = {
            attachmentPath,
            clientFile: opts.clientFile,
            mimeType: downloaded.mimeType,
            sizeBytes: downloaded.sizeBytes,
          };
          if (outputJson(opts, result)) return;
          console.log(`Attachment downloaded: ${opts.clientFile}`);
        },
      ),
    );

  project
    .command("list")
    .description("List projects")
    .option("--include-personal", "Include the personal project")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: ProjectListCommandOptions) => {
        const sdk = createCliBbSdk(getUrl());
        const projects = await sdk.projects.list({
          includePersonal: opts.includePersonal,
        });
        if (outputJson(opts, projects)) return;
        if (projects.length === 0) {
          console.log("No projects found");
          return;
        }
        printProjectTable(projects);
      }),
    );

  project
    .command("discover")
    .description("Find git repositories used recently on a machine")
    .option("--machine <id-or-name>", "Machine to scan")
    .option("--host <id-or-name>", "Alias for --machine")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: ProjectDiscoverCommandOptions) => {
        const serverUrl = getUrl();
        const sdk = createCliBbSdk(serverUrl);
        const hostId = await resolveProjectSourceHostId(opts, serverUrl);
        const result = await sdk.hosts.experimental_discoverRepos({ hostId });
        if (outputJson(opts, result)) return;
        if (result.repos.length === 0) {
          console.log("No recently used git repositories found");
        } else {
          printDiscoveredRepoTable(result.repos);
        }
        if (result.truncated) {
          console.log("The scan ran out of time, so the list may be partial.");
        }
      }),
    );

  project
    .command("history <id>")
    .description("List a project's prompt history")
    .option("--limit <count>", "Maximum history entries")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: ProjectHistoryCommandOptions) => {
        if (opts.limit !== undefined && !/^\d+$/u.test(opts.limit)) {
          throw new Error("--limit must be a positive integer.");
        }
        const result = await createCliBbSdk(getUrl()).projects.promptHistory({
          projectId: id,
          ...(opts.limit ? { limit: opts.limit } : {}),
        });
        printJsonResult(result);
      }),
    );

  project
    .command("reorder <id>")
    .description("Move a project between adjacent projects")
    .option("--after <id>", "Previous project, or omit for the start")
    .option("--before <id>", "Next project, or omit for the end")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: ProjectReorderCommandOptions) => {
        const result = await createCliBbSdk(getUrl()).projects.reorder({
          projectId: id,
          previousProjectId: opts.after ?? null,
          nextProjectId: opts.before ?? null,
        });
        if (outputJson(opts, result)) return;
        console.log(`Project ${id} reordered`);
      }),
    );

  project
    .command("branches <id>")
    .description("List branches available for a project source")
    .requiredOption("--host <id>", "Source machine ID")
    .option("--query <query>", "Branch-name filter")
    .option("--limit <count>", "Maximum branches")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: ProjectDiscoveryCommandOptions) => {
        const result = await createCliBbSdk(getUrl()).projects.branches({
          projectId: id,
          hostId: opts.host ?? "",
          ...(opts.query ? { query: opts.query } : {}),
          ...(opts.limit ? { limit: opts.limit } : {}),
        });
        printJsonResult(result);
      }),
    );

  addProjectWorkspaceRoutingOptions(project.command("paths <id>"))
    .description("Search project workspace files and directories")
    .option("--query <query>", "Fuzzy path query")
    .option("--limit <count>", "Maximum paths")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: ProjectDiscoveryCommandOptions) => {
        const serverUrl = getUrl();
        const result = await createCliBbSdk(getUrl()).projects.paths({
          projectId: id,
          ...(await resolveMachineEnvironmentRouting(opts, serverUrl)),
          includeFiles: "true",
          includeDirectories: "true",
          ...(opts.query ? { query: opts.query } : {}),
          ...(opts.limit ? { limit: opts.limit } : {}),
        });
        printJsonResult(result);
      }),
    );

  addProjectWorkspaceRoutingOptions(project.command("commands <id>"))
    .description("List provider commands and skills available to a project")
    .requiredOption("--provider <id>", "Provider ID")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: ProjectDiscoveryCommandOptions) => {
        const serverUrl = getUrl();
        const result = await createCliBbSdk(getUrl()).projects.commands({
          projectId: id,
          provider: opts.provider ?? "",
          ...(await resolveMachineEnvironmentRouting(opts, serverUrl)),
        });
        printJsonResult(result);
      }),
    );

  addProjectWorkspaceRoutingOptions(project.command("files <id>"))
    .description("List files in a project workspace")
    .option("--query <query>", "Fuzzy file query")
    .option("--limit <count>", "Maximum files")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: ProjectDiscoveryCommandOptions) => {
        const serverUrl = getUrl();
        const result = await createCliBbSdk(serverUrl).projects.files({
          projectId: id,
          ...(await resolveMachineEnvironmentRouting(opts, serverUrl)),
          ...(opts.query ? { query: opts.query } : {}),
          ...(opts.limit ? { limit: opts.limit } : {}),
        });
        printJsonResult(result);
      }),
    );

  addProjectWorkspaceRoutingOptions(project.command("content <id> <path>"))
    .description("Read project workspace file content")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          id: string,
          path: string,
          opts: ProjectDiscoveryCommandOptions,
        ) => {
          const serverUrl = getUrl();
          const result = await createCliBbSdk(serverUrl).projects.fileContent({
            projectId: id,
            path,
            ...(await resolveMachineEnvironmentRouting(opts, serverUrl)),
          });
          if (outputJson(opts, result)) return;
          console.log(result.content);
        },
      ),
    );

  project
    .command("create")
    .description("Create a project")
    .requiredOption("--name <name>", "Project name")
    .option("--root <path>", "Project source path")
    .option(
      "--machine <id-or-name>",
      "Execution machine ID or unambiguous name",
    )
    .option("--host <id-or-name>", "Alias for --machine")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (opts: ProjectCreateCommandOptions) => {
        const serverUrl = getUrl();
        const sdk = createCliBbSdk(serverUrl);
        const hostId = await resolveProjectSourceHostId(opts, serverUrl);
        const source = buildProjectSourceFromOptions({
          hostId,
          path: opts.root,
        });
        const created = await sdk.projects.create({
          name: opts.name,
          source,
        });
        if (outputJson(opts, created)) return;
        console.log(`Project created: ${created.id}`);
        printProject(created);
      }),
    );

  project
    .command("show <id>")
    .description("Show project details")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: ProjectShowCommandOptions) => {
        const sdk = createCliBbSdk(getUrl());
        const found = await sdk.projects.get({ projectId: id });
        if (outputJson(opts, found)) return;
        printProject(found);
      }),
    );

  project
    .command("update <id>")
    .description("Update a project")
    .option("--name <name>", "Set the project name")
    .option(
      "--default-provider <id>",
      "Provider of the project's default model for new threads",
    )
    .option(
      "--default-model <model>",
      "Model new threads in this project start with (see bb provider models)",
    )
    .option(
      "--default-reasoning-level <level>",
      "Reasoning level new threads in this project start with",
    )
    .option(
      "--clear-default-model",
      "Remove the project's default model; new threads use the last-used choice",
    )
    .option(
      "--default-permission-mode <mode>",
      "Permission mode new threads in this project start with: accept-edits, auto, or full",
    )
    .option(
      "--clear-default-permission-mode",
      "Remove the project's default permission mode; new threads use the last-used choice",
    )
    .option(
      "--default-environment <provider-id>",
      "Environment provider new threads in this project start in (see bb environment providers)",
    )
    .option(
      "--default-environment-inputs <json>",
      "Inputs for --default-environment, as JSON matching the provider's schema",
    )
    .option(
      "--clear-default-environment",
      "Remove the project's default environment; new threads use bb's built-in placement",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: ProjectUpdateCommandOptions) => {
        const defaultModel = parseProjectDefaultModelOptions(opts);
        const defaultPermissionMode =
          parseProjectDefaultPermissionModeOptions(opts);
        assertDefaultEnvironmentOptions(opts);
        if (
          opts.name === undefined &&
          defaultModel === undefined &&
          defaultPermissionMode === undefined &&
          opts.defaultEnvironment === undefined &&
          opts.clearDefaultEnvironment !== true
        ) {
          throw new Error(
            "No changes requested. Provide --name, --default-model, --default-permission-mode, --default-environment, or a --clear-default-* flag.",
          );
        }
        const sdk = createCliBbSdk(getUrl());
        const defaultEnvironment = await resolveDefaultEnvironmentOptions(
          sdk,
          id,
          opts,
        );
        const updated = await sdk.projects.update({
          projectId: id,
          ...(opts.name !== undefined ? { name: opts.name } : {}),
          ...(defaultModel !== undefined ? { defaultModel } : {}),
          ...(defaultPermissionMode !== undefined
            ? { defaultPermissionMode }
            : {}),
          ...(defaultEnvironment !== undefined ? { defaultEnvironment } : {}),
        });
        if (outputJson(opts, updated)) return;
        console.log(`Project ${updated.id} updated`);
        printProject(updated);
      }),
    );

  project
    .command("delete <id>")
    .description("Delete a project and all its threads")
    .option("--yes", "Skip confirmation prompt")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (id: string, opts: ProjectDeleteCommandOptions) => {
        if (!opts.yes) {
          const confirmed = await confirmDestructiveAction(
            `Delete project ${id} and all its threads?`,
          );
          if (!confirmed) {
            console.log("Aborted.");
            return;
          }
        }
        const sdk = createCliBbSdk(getUrl());
        const result = await sdk.projects.delete({ projectId: id });
        reportOperation(
          opts,
          { ...result, id },
          {
            complete: `Project ${id} deleted`,
            inProgress: `Project ${id} deleted; its environments are still being cleaned up`,
          },
        );
      }),
    );

  source
    .command("add <projectId>")
    .description("Add a source to a project")
    .option("--path <path>", "Local path source")
    .option("--clone", "Clone the project's Git remote on the machine")
    .option("--remote-url <url>", "Git remote URL override for --clone")
    .option("--target-path <path>", "Destination path override for --clone")
    .option(
      "--machine <id-or-name>",
      "Execution machine ID or unambiguous name",
    )
    .option("--host <id-or-name>", "Alias for --machine")
    .option("--default", "Mark the new source as default")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (projectId: string, opts: ProjectSourceAddCommandOptions) => {
          const serverUrl = getUrl();
          const sdk = createCliBbSdk(serverUrl);
          validateProjectSourceAddOptions(opts);
          const hostId = await resolveProjectSourceHostId(opts, serverUrl);
          const createPayload = buildProjectSourceAddRequest({
            ...opts,
            hostId,
          });
          const created = await sdk.projects.sources.add({
            projectId,
            ...createPayload,
          });

          const sourceResponse = opts.default
            ? await sdk.projects.sources.update({
                projectId,
                sourceId: created.id,
                isDefault: true,
                type: "local_path",
              })
            : created;

          if (outputJson(opts, sourceResponse)) return;
          console.log(`Project source added: ${sourceResponse.id}`);
          printProjectSource(sourceResponse);
        },
      ),
    );

  source
    .command("update <projectId> <sourceId>")
    .description("Update a project source")
    .option("--path <path>", "New local path for a local path source")
    .option("--default", "Mark this source as default")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          projectId: string,
          sourceId: string,
          opts: ProjectSourceUpdateCommandOptions,
        ) => {
          const sdk = createCliBbSdk(getUrl());
          const project = await sdk.projects.get({ projectId });
          const existingSource = requireProjectSource(project, sourceId);
          const updatePayload = buildProjectSourceUpdateRequest(
            existingSource,
            opts,
          );
          const updated = await sdk.projects.sources.update({
            projectId,
            sourceId,
            ...updatePayload,
          });

          if (outputJson(opts, updated)) return;
          console.log(`Project source updated: ${updated.id}`);
          printProjectSource(updated);
        },
      ),
    );

  source
    .command("delete <projectId> <sourceId>")
    .description("Delete a project source")
    .option("--yes", "Skip confirmation prompt")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          projectId: string,
          sourceId: string,
          opts: ProjectSourceDeleteCommandOptions,
        ) => {
          if (!opts.yes) {
            const confirmed = await confirmDestructiveAction(
              `Delete project source ${sourceId} from project ${projectId}?`,
            );
            if (!confirmed) {
              console.log("Aborted.");
              return;
            }
          }

          const sdk = createCliBbSdk(getUrl());
          await sdk.projects.sources.delete({ projectId, sourceId });
          const result = { ok: true as const, projectId, sourceId };
          if (outputJson(opts, result)) return;
          console.log(`Project source ${sourceId} deleted`);
        },
      ),
    );

  folder
    .command("list <projectId>")
    .description(
      "List a project's folders on a machine: the main folder first, then the extra folders (--json lists the extra folders only)",
    )
    .option(
      "--machine <id-or-name>",
      "Machine whose checkout to read (default: this machine)",
    )
    .option("--host <id-or-name>", "Alias for --machine")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (projectId: string, opts: ProjectFolderCommandOptions) => {
        const serverUrl = getUrl();
        const sdk = createCliBbSdk(serverUrl);
        const projectSource = await resolveProjectFolderSource(sdk, {
          opts,
          projectId,
          serverUrl,
        });
        const folders = await sdk.projects.sources.experimental_folders.list({
          projectId,
          sourceId: projectSource.id,
        });
        if (outputJson(opts, folders)) return;
        const labelWidth = Math.max(
          "main".length,
          ...folders.map((entry) => entry.id.length),
        );
        console.log(`${"main".padEnd(labelWidth)}  ${projectSource.path}`);
        for (const entry of folders) {
          console.log(`${entry.id.padEnd(labelWidth)}  ${entry.path}`);
        }
      }),
    );

  folder
    .command("add <projectId> <path>")
    .description(
      "Add an existing folder that every thread of the project can read and write",
    )
    .option(
      "--machine <id-or-name>",
      "Machine whose checkout gets the folder (default: this machine)",
    )
    .option("--host <id-or-name>", "Alias for --machine")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          projectId: string,
          path: string,
          opts: ProjectFolderCommandOptions,
        ) => {
          const serverUrl = getUrl();
          const sdk = createCliBbSdk(serverUrl);
          const projectSource = await resolveProjectFolderSource(sdk, {
            opts,
            projectId,
            serverUrl,
          });
          const added = await sdk.projects.sources.experimental_folders.add({
            projectId,
            sourceId: projectSource.id,
            path,
          });
          if (outputJson(opts, added)) return;
          console.log(`Project folder added: ${added.id}  ${added.path}`);
        },
      ),
    );

  folder
    .command("update <projectId> <pathOrId> <newPath>")
    .description("Point one of a project's extra folders at another path")
    .option(
      "--machine <id-or-name>",
      "Machine whose checkout has the folder (default: this machine)",
    )
    .option("--host <id-or-name>", "Alias for --machine")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          projectId: string,
          pathOrId: string,
          newPath: string,
          opts: ProjectFolderCommandOptions,
        ) => {
          const serverUrl = getUrl();
          const sdk = createCliBbSdk(serverUrl);
          const projectSource = await resolveProjectFolderSource(sdk, {
            opts,
            projectId,
            serverUrl,
          });
          const target = await resolveProjectFolder(sdk, {
            pathOrId,
            projectId,
            sourceId: projectSource.id,
          });
          const updated =
            await sdk.projects.sources.experimental_folders.update({
              projectId,
              sourceId: projectSource.id,
              folderId: target.id,
              path: newPath,
            });
          if (outputJson(opts, updated)) return;
          console.log(
            `Project folder updated: ${updated.id}  ${target.path} -> ${updated.path}`,
          );
        },
      ),
    );

  folder
    .command("remove <projectId> <pathOrId>")
    .description("Remove an extra folder from a project")
    .option(
      "--machine <id-or-name>",
      "Machine whose checkout loses the folder (default: this machine)",
    )
    .option("--host <id-or-name>", "Alias for --machine")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (
          projectId: string,
          pathOrId: string,
          opts: ProjectFolderCommandOptions,
        ) => {
          const serverUrl = getUrl();
          const sdk = createCliBbSdk(serverUrl);
          const projectSource = await resolveProjectFolderSource(sdk, {
            opts,
            projectId,
            serverUrl,
          });
          const target = await resolveProjectFolder(sdk, {
            pathOrId,
            projectId,
            sourceId: projectSource.id,
          });
          await sdk.projects.sources.experimental_folders.remove({
            projectId,
            sourceId: projectSource.id,
            folderId: target.id,
          });
          const result = {
            ok: true as const,
            projectId,
            folderId: target.id,
            path: target.path,
          };
          if (outputJson(opts, result)) return;
          console.log(`Project folder removed: ${target.path}`);
        },
      ),
    );
}

function parseProjectDefaultModelOptions(
  opts: ProjectUpdateCommandOptions,
): ProjectDefaultModel | null | undefined {
  const fields = [
    opts.defaultProvider,
    opts.defaultModel,
    opts.defaultReasoningLevel,
  ];
  if (opts.clearDefaultModel === true) {
    if (fields.some((field) => field !== undefined)) {
      throw new Error(
        "--clear-default-model cannot be combined with --default-provider, --default-model or --default-reasoning-level.",
      );
    }
    return null;
  }
  if (fields.every((field) => field === undefined)) {
    return undefined;
  }
  if (
    opts.defaultProvider === undefined ||
    opts.defaultModel === undefined ||
    opts.defaultReasoningLevel === undefined
  ) {
    throw new Error(
      "Set a default model with all of --default-provider, --default-model and --default-reasoning-level.",
    );
  }
  return {
    providerId: opts.defaultProvider,
    model: opts.defaultModel,
    reasoningLevel: opts.defaultReasoningLevel,
  };
}

function parseProjectDefaultPermissionModeOptions(
  opts: ProjectUpdateCommandOptions,
): PermissionMode | null | undefined {
  if (opts.clearDefaultPermissionMode === true) {
    if (opts.defaultPermissionMode !== undefined) {
      throw new Error(
        "--clear-default-permission-mode cannot be combined with --default-permission-mode.",
      );
    }
    return null;
  }
  if (opts.defaultPermissionMode === undefined) {
    return undefined;
  }
  const parsed = permissionModeSchema.safeParse(opts.defaultPermissionMode);
  if (!parsed.success) {
    throw new Error(
      `Unknown permission mode '${opts.defaultPermissionMode}'. Use accept-edits, auto, or full.`,
    );
  }
  return parsed.data;
}

function assertDefaultEnvironmentOptions(
  opts: ProjectUpdateCommandOptions,
): void {
  if (
    opts.clearDefaultEnvironment === true &&
    (opts.defaultEnvironment !== undefined ||
      opts.defaultEnvironmentInputs !== undefined)
  ) {
    throw new Error(
      "--clear-default-environment cannot be combined with --default-environment or --default-environment-inputs.",
    );
  }
  if (
    opts.defaultEnvironment === undefined &&
    opts.defaultEnvironmentInputs !== undefined
  ) {
    throw new Error(
      "--default-environment-inputs requires --default-environment.",
    );
  }
}

function parseDefaultEnvironmentInputs(raw: string): JsonValue {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("--default-environment-inputs must be valid JSON.");
  }
  return jsonValueSchema.parse(parsed);
}

async function resolveDefaultEnvironmentOptions(
  sdk: ReturnType<typeof createCliBbSdk>,
  projectId: string,
  opts: ProjectUpdateCommandOptions,
): Promise<ProjectDefaultEnvironment | null | undefined> {
  if (opts.clearDefaultEnvironment === true) {
    return null;
  }
  if (opts.defaultEnvironment === undefined) {
    return undefined;
  }
  const requested = opts.defaultEnvironment.trim();
  const providers = await sdk.environments.listProviders({ projectId });
  const match = providers.find((provider) => provider.id === requested);
  if (match === undefined) {
    const available = providers.map((provider) => provider.id).join(", ");
    throw new Error(
      `Unknown environment provider '${requested}'.${available ? ` Available: ${available}.` : ""}`,
    );
  }
  let inputs =
    opts.defaultEnvironmentInputs === undefined
      ? null
      : parseDefaultEnvironmentInputs(opts.defaultEnvironmentInputs);
  if (match.inputs !== null && inputs === null) {
    if (!match.acceptsEmptyInputs) {
      throw new Error(
        `The '${match.id}' environment provider needs --default-environment-inputs <json>; \`bb environment providers --json\` shows its schema.`,
      );
    }
    inputs = {};
  }
  if (match.inputs === null && inputs !== null) {
    throw new Error(
      `The '${match.id}' environment provider takes no --default-environment-inputs.`,
    );
  }
  return { environmentProviderId: match.id, inputs };
}

function formatProjectDefaultEnvironment(project: ProjectResponse): string {
  const configured = project.defaultEnvironment;
  if (configured === null) {
    return "none (a worktree for Git projects, the folder otherwise)";
  }
  return configured.inputs === null
    ? configured.environmentProviderId
    : `${configured.environmentProviderId} ${JSON.stringify(configured.inputs)}`;
}

function formatProjectDefaultModel(project: ProjectResponse): string {
  return project.defaultModel === null
    ? "none (new threads use the last-used choice)"
    : `${project.defaultModel.providerId} ${project.defaultModel.model} (${project.defaultModel.reasoningLevel} reasoning)`;
}

function printProject(project: ProjectResponse): void {
  console.log("");
  console.log(`  ID:       ${project.id}`);
  console.log(`  Name:     ${project.name}`);
  console.log(`  Default model: ${formatProjectDefaultModel(project)}`);
  console.log(
    `  Default permission mode: ${project.defaultPermissionMode ?? "none (new threads use the last-used choice)"}`,
  );
  console.log(
    `  Default environment: ${formatProjectDefaultEnvironment(project)}`,
  );
  console.log(`  Created:  ${new Date(project.createdAt).toLocaleString()}`);
  console.log(`  Updated:  ${new Date(project.updatedAt).toLocaleString()}`);
  if (project.sources.length > 0) {
    console.log("  Sources:");
    for (const source of project.sources) {
      const defaultMarker = source.isDefault ? " [default]" : "";
      console.log(`    ${source.type}  ${source.path}${defaultMarker}`);
    }
  }
  console.log("");
}

function printDiscoveredRepoTable(repos: HostDiscoveredRepo[]): void {
  const rows = repos.map((repo) => [
    repo.name,
    repo.path,
    repo.lastActivityAt.slice(0, 10),
    repo.projectId ?? "-",
  ]);
  printBorderlessTable(
    {
      head: ["NAME", "PATH", "LAST ACTIVE", "PROJECT"],
      colWidths: columnWidths(
        [["NAME", "PATH", "LAST ACTIVE", "PROJECT"], ...rows],
        [4, 4, 4, 4],
      ),
      trimTrailingWhitespace: true,
    },
    rows,
  );
}

function printProjectTable(projects: ProjectResponse[]): void {
  const rows = projects.map((project) => {
    const source = getProjectDisplaySource(project);
    return [project.id, project.name, source?.path ?? "-"];
  });
  printBorderlessTable(
    {
      head: ["ID", "Name", "Path"],
      colWidths: columnWidths(rows, [4, 4, 4]),
      trimTrailingWhitespace: true,
    },
    rows,
  );
}
