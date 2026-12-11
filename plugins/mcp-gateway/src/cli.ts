import { PluginCliError, cliCommand, defineCli } from "@get-bb/plugin-sdk";
import type { PluginCliContext } from "@get-bb/plugin-sdk";
import {
  MANAGEMENT_RANK,
  managementSchema,
  type Management,
  type PolicyControls,
} from "./thread-policy.js";
import { z } from "zod";
import { ConnectionError, eraPreferenceSchema } from "./connections.js";
import type { Gateway } from "./engine/gateway.js";
import { importCommand } from "./import/cli.js";
import type { ImportService } from "./import/contract.js";
import type { ImportMachines } from "./import/plugin.js";
import type {
  Manage,
  ManageContext,
  ManageOutcome,
  SecretSpec,
} from "./manage.js";
import { signInCommands } from "./oauth/cli.js";
import type { SignInService } from "./oauth/sign-in.js";
import { commandLine } from "./stdio/spec.js";
import type {
  AccessEntry,
  Connection,
  ConnectionProbe,
  ConnectionService,
  ToolChangeView,
} from "./service.js";
import { waitingLine } from "./tool-review.js";
import { changeDiff, diffText, hasChanges } from "./line-diff.js";
import { exposedUri } from "./engine/names.js";
import type { SkillLoader } from "./skill-loader.js";
import { CLI_TOKEN_TTL_MAX_MS, TOKEN_HEADER } from "./tokens.js";
import type { CliToken, SessionTokens } from "./tokens.js";
import { onInThreads } from "./access-text.js";
import type { ThreadOn } from "./thread-reach.js";

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;
const CONNECTION_POSITIONAL = {
  name: "connection",
  description: "A connection's short name or id, from `bb mcp-gateway list`",
  required: true,
} as const;
const HEADER_OPTION = {
  type: "string",
  repeatable: true,
  description:
    'A header sent with every request, as "Name: value". Repeat for more. Prefer --bearer-stdin for a token',
  aliases: ["headers"],
} as const;
const BEARER_OPTION = {
  type: "string",
  stdin: true,
  description:
    'A token sent as "Authorization: Bearer <token>". Pipe it with --bearer-stdin to keep it out of the process list',
  aliases: ["token", "api-key"],
} as const;
const ERA_OPTION = {
  type: "enum",
  values: eraPreferenceSchema.options,
  description:
    "Protocol era to speak: auto probes the server, modern is 2026-07-28, legacy is 2025-11-25 and older",
} as const;

const HOME_OPTION = {
  type: "string",
  description:
    'Where the connection exists: "global" for every project, or a project id for that project only',
} as const;
const ADD_HOME_OPTION = {
  type: "string",
  description:
    'Where the connection exists: "global" for every project (the default), or a project id for that project only. From a thread, "project" is the thread\'s project, and the person can change it on the card',
} as const;
const THIS_THREAD_ONLY_OPTION = {
  type: "boolean",
  description:
    "Only from a thread: propose it for this thread only. The person can change it on the card",
} as const;

function homeFromThread(
  home: string | undefined,
  projectId: string,
  what: string,
): "global" | "project" {
  if (home === undefined || home === "global") return "global";
  if (home === "project" || home === projectId) return "project";
  throw new PluginCliError(
    `From a thread, ${what} is for every project or for this thread's project`,
    {
      code: "invalid_input",
      hint: "Leave --home out for every project, or pass --home project.",
    },
  );
}

function onlyThisThreadNeedsThread(given: boolean | undefined): void {
  if (given !== true) return;
  throw new PluginCliError("--this-thread-only needs a thread", {
    code: "invalid_input",
    hint: "Run the command from a thread, or add it with --off and switch it on for one thread with `bb mcp-gateway access <connection> --thread <id> --set on`.",
  });
}
const SWITCH_VALUES = ["on", "off", "default"] as const;
const ASK_HEADER_OPTION = {
  type: "string",
  repeatable: true,
  description:
    'Only from a thread: a header whose value the person types into a masked card, as "Name" or "Name=what it is"',
} as const;

function askedHeaders(
  entries: readonly string[] | undefined,
  connectionName: string,
): SecretSpec[] {
  return (entries ?? []).map((entry) => {
    const at = entry.indexOf("=");
    const name = (at < 0 ? entry : entry.slice(0, at)).trim();
    const description = at < 0 ? "" : entry.slice(at + 1).trim();
    return {
      kind: "header" as const,
      name,
      description:
        description === "" ? `${name} for ${connectionName}` : description,
    };
  });
}

function noSecretsFromThread(given: boolean): void {
  if (!given) return;
  throw new PluginCliError(
    "From a thread, header values are typed by the person, not passed on the command line",
    {
      code: "secret_in_thread",
      hint: "Use --ask-header <name> and bb asks the person for the value in a masked card in this thread.",
    },
  );
}

function needsThread(given: boolean): void {
  if (!given) return;
  throw new PluginCliError("--ask-header needs a thread to ask in", {
    code: "invalid_input",
    hint: "Run the command from a thread, or pass the value with --header or --bearer-stdin.",
  });
}

function fromOutcome(
  outcome: ManageOutcome,
  json: boolean | undefined,
): { exitCode: number; stdout: string } {
  const succeeded =
    outcome.status === "applied" ||
    outcome.status === "unchanged" ||
    outcome.status === "found";
  return {
    exitCode: succeeded ? 0 : 1,
    stdout: json === true ? JSON.stringify(outcome, null, 2) : outcome.message,
  };
}

function homeOf(value: string): string | null {
  return value === "global" ? null : value;
}

const TOKEN_TTL_DEFAULT_MS = 60 * 60_000;

const at = (time: number | null): string | null =>
  time === null ? null : new Date(time).toISOString();

function tokenScope(token: CliToken): string {
  if (token.threadId !== null) return `thread ${token.threadId}`;
  if (token.projectId !== null) return `project ${token.projectId}`;
  return "global connections";
}

function describeToken(token: CliToken): string {
  return [
    token.id,
    token.name ?? "CLI",
    tokenScope(token),
    `created ${at(token.createdAt)}`,
    `expires ${at(token.expiresAt)}`,
    token.lastUsedAt === null
      ? "never used"
      : `last used ${at(token.lastUsedAt)}`,
    ...(token.revokedAt === null ? [] : [`revoked ${at(token.revokedAt)}`]),
  ].join("  ");
}

const jsonObjectSchema = z.record(z.string(), z.unknown());

export interface CliDependencies {
  imports: ImportService;
  machines(): Promise<ImportMachines>;
  needsValues(connection: string): string[];
  service: ConnectionService;
  gateway: Gateway;
  tokens: SessionTokens;
  signIn: SignInService;
  manage: Manage;
  skills: SkillLoader;
  controls: PolicyControls;

  endpoint(): string;
  projectOfThread(threadId: string): Promise<string>;
  threadsOn(
    connectionIds: readonly string[],
  ): Promise<Record<string, readonly ThreadOn[]>>;
}

function ok(stdout: string): { exitCode: number; stdout: string } {
  return { exitCode: 0, stdout };
}

function refuse(error: unknown): never {
  if (error instanceof ConnectionError) {
    throw new PluginCliError(error.message, {
      code: `connection_${error.code}`,
      hint:
        error.code === "not_found"
          ? "Run `bb mcp-gateway list` to see the connections."
          : "Run `bb mcp-gateway add --help` for the accepted values.",
    });
  }
  if (error instanceof z.ZodError) {
    const [issue] = error.issues;
    throw new PluginCliError(
      issue === undefined
        ? "invalid input"
        : `${issue.path.join(".") || "input"}: ${issue.message}`,
      {
        code: "invalid_input",
        hint: "Run the command with --help for the accepted values.",
      },
    );
  }
  throw error;
}

function parseHeaders(
  entries: readonly string[] | undefined,
  bearer: string | undefined,
): Record<string, string> | undefined {
  if ((entries === undefined || entries.length === 0) && bearer === undefined)
    return undefined;
  const headers: Record<string, string> = {};
  for (const entry of entries ?? []) {
    const at = entry.indexOf(":");
    if (at <= 0) {
      throw new PluginCliError(`"${entry}" is not a header`, {
        code: "invalid_header",
        hint: 'Write a header as "Name: value", for example --header "X-Api-Key: abc".',
      });
    }
    headers[entry.slice(0, at).trim()] = entry.slice(at + 1).trim();
  }
  if (bearer !== undefined) headers.Authorization = `Bearer ${bearer}`;
  return headers;
}

function describeProbe(probe: ConnectionProbe): string {
  return probe.ok
    ? `Reached ${probe.serverName} ${probe.serverVersion} (protocol ${probe.protocolVersion}, ${probe.toolCount} ${probe.toolCount === 1 ? "tool" : "tools"}).`
    : probe.reason === "needs_sign_in"
      ? "The server needs you to sign in: run `bb mcp-gateway sign-in <connection>` and open the address it prints."
      : probe.reason === "needs_approval"
        ? "The command runs only after you approve it: run `bb mcp-gateway approve <connection>` to see what it runs."
        : `Could not reach the server: ${probe.error}`;
}

function reviewSuffix(
  summary: { reviewing: boolean; pending: number } | undefined,
): string {
  if (summary === undefined) return "";
  const parts = [
    ...(summary.pending === 0
      ? []
      : [
          `${summary.pending === 1 ? "1 tool change" : `${summary.pending} tool changes`} to review`,
        ]),
    ...(summary.reviewing ? [] : ["tool changes not reviewed"]),
  ];
  return parts.length === 0 ? "" : `  ${parts.join(", ")}`;
}

function describeChange(change: ToolChangeView): string {
  const notes = [
    change.kind === "new" ? "new tool" : "changed",
    ...(change.keptHidden ? ["kept hidden"] : []),
    ...(change.enabled ? [] : ["switched off"]),
  ];
  const lines = [`${change.tool}  (${notes.join(", ")})`];
  if (change.after === null) {
    lines.push(
      `  Its definition is ${Math.ceil(change.size / 1024)} KB, too large to keep for review.`,
    );
    return lines.join("\n");
  }
  const diff = changeDiff(change.before, change.after);
  for (const [label, parts] of [
    ["description", diff.description],
    ["definition", diff.details],
  ] as const) {
    if (parts.length === 0) continue;
    if (hasChanges(parts))
      lines.push(`  ${label}:`, ...diffText(parts, "    "));
    else lines.push(`  ${label}: unchanged`);
  }
  return lines.join("\n");
}

function describeConnection(
  connection: Connection,
  threads: readonly ThreadOn[] = [],
): string {
  const headers =
    connection.headerNames.length === 0
      ? ""
      : `  headers: ${connection.headerNames.join(", ")}`;
  const signIn =
    connection.machine !== null
      ? connection.machine.refusedAt !== null
        ? `  credentials refused (client ${connection.machine.clientId})`
        : connection.machine.hasToken
          ? `  signed in as a machine (client ${connection.machine.clientId})`
          : `  machine sign-in set up, no token yet (client ${connection.machine.clientId})`
      : connection.signIn === null
        ? ""
        : connection.signIn.needsMoreAccess
          ? "  signed in, needs more access"
          : connection.signIn.organization
            ? `  signed in through ${connection.organization?.label ?? "your organization"}`
            : connection.authorizationServer !== null &&
                connection.authorizationServer.listed > 1
              ? `  signed in at ${connection.authorizationServer.label}`
              : "  signed in";
  const target =
    connection.command === null
      ? (connection.url ?? "")
      : `${commandLine(connection.command)}  ${launchStatus(connection)}`;
  const inThreads =
    threads.length === 0
      ? ""
      : `  ${onInThreads(threads.length).toLowerCase()}: ${threads.map((thread) => thread.title).join(", ")}`;
  return `${connection.slug}  ${connection.enabled ? "on " : "off"}  ${connection.name}  ${target}${headers}${signIn}${inThreads}`;
}

function launchStatus(connection: Connection): string {
  const launch = connection.launch;
  if (launch === null) return "";
  if (!launch.approved) return "needs approval";
  if (launch.missingValues.length > 0)
    return `needs values: ${launch.missingValues.join(", ")}`;
  return launch.running > 0 ? "running" : "approved";
}

function describeLaunch(
  connection: Connection,
  machine: string,
  digest: string,
): string {
  const spec = connection.command;
  if (spec === null) return `${connection.name} runs no command.`;
  return [
    `${connection.name} (${connection.slug})`,
    `Machine: ${machine}`,
    `Command: ${commandLine(spec)}`,
    `Working directory: ${spec.cwd ?? "the home directory"}`,
    `Environment: ${spec.env.length === 0 ? "none" : spec.env.join(", ")}`,
    `Status: ${launchStatus(connection)}`,
    `Digest: ${digest}`,
  ].join("\n");
}

const COMMAND_OPTIONS = {
  arg: {
    type: "string",
    repeatable: true,
    description:
      "One argument, passed as is: no shell, nothing expanded. Repeat in order",
  },
  machine: {
    type: "string",
    description:
      "The machine it runs on, by name or id. From a thread, defaults to the thread's machine",
  },
  cwd: {
    type: "string",
    description:
      "Absolute working directory on that machine; defaults to the home directory",
  },
  env: {
    type: "string",
    repeatable: true,
    description:
      "The name of an environment variable it gets. You enter the value later with `set-env`, or on the card in a thread",
  },
} as const;

function describeAccess(entry: AccessEntry): string {
  const why =
    entry.override === null ? "inherited" : `switched ${entry.override} here`;
  return `${entry.connection}  ${entry.on ? "on " : "off"}  ${entry.name}  (${why})`;
}

export function createCli(dependencies: CliDependencies) {
  const { service, gateway, tokens, manage, skills, controls } = dependencies;
  const refusing = <T>(run: () => T): T => {
    try {
      return run();
    } catch (error) {
      return refuse(error);
    }
  };
  const inThread = async (
    context: PluginCliContext,
  ): Promise<ManageContext | null> => {
    const threadId = context.threadId;
    if (threadId === undefined || threadId === "") return null;
    return {
      threadId,
      projectId:
        context.projectId ?? (await dependencies.projectOfThread(threadId)),
      signal: new AbortController().signal,
      via: "cli",
    };
  };
  const machineOf = async (
    reference: string,
  ): Promise<{ id: string; name: string }> => {
    const { machines } = await dependencies.machines();
    const wanted = reference.trim().toLowerCase();
    const found =
      machines.find((machine) => machine.id === reference.trim()) ??
      machines.filter((machine) => machine.name.toLowerCase() === wanted);
    const match = Array.isArray(found)
      ? found.length === 1
        ? found[0]
        : undefined
      : found;
    if (match === undefined) {
      throw new PluginCliError(`No single machine "${reference}"`, {
        code: "invalid_input",
        hint: `The machines are: ${machines.map((machine) => `${machine.name} (${machine.id})`).join(", ") || "none"}.`,
      });
    }
    return { id: match.id, name: match.name };
  };
  const pendingChanges = async (
    reference: string | undefined,
    context: PluginCliContext,
    json: boolean | undefined,
  ): Promise<{ exitCode: number; stdout: string }> => {
    if (context.threadId !== undefined && context.threadId !== "") {
      throw new PluginCliError(
        "Tool changes waiting for review are for the person, not agents",
        {
          code: "forbidden",
          hint: "bb hides them from agents until a person approves them. Ask the person to review them in Settings → MCP connections, or run bb mcp-gateway review <connection> --approve to ask them in a card.",
        },
      );
    }
    if (reference === undefined) {
      throw new PluginCliError("--pending needs a connection", {
        code: "invalid_input",
        hint: "For example: bb mcp-gateway tools linear --pending",
      });
    }
    const changes = await service.toolChanges(reference);
    if (json === true) return ok(JSON.stringify({ changes }, null, 2));
    if (changes.length === 0) return ok("No tool changes wait for review.");
    return ok(changes.map(describeChange).join("\n\n"));
  };
  const machineName = async (hostId: string): Promise<string> => {
    const { machines } = await dependencies.machines();
    return machines.find((machine) => machine.id === hostId)?.name ?? hostId;
  };
  return defineCli({
    name: "mcp-gateway",
    summary: "Connect MCP servers to bb once and use them from every agent",
    commands: {
      list: cliCommand({
        summary:
          "List the MCP servers connected to bb, or which are on in one project or thread",
        options: {
          project: {
            type: "string",
            description:
              "List the connections of this project, each on or off there",
          },
          thread: {
            type: "string",
            description:
              "List the connections of this thread, each on or off there",
          },
          json: JSON_OPTION,
        },
        constraints: [{ kind: "at-most-one", options: ["project", "thread"] }],
        async run(input) {
          const { project, thread } = input.options;
          if (project !== undefined || thread !== undefined) {
            const scope = {
              threadId: thread ?? null,
              projectId:
                thread === undefined
                  ? (project ?? null)
                  : await dependencies.projectOfThread(thread),
            };
            const entries = service.access(scope);
            if (input.options.json)
              return ok(
                JSON.stringify({ ...scope, connections: entries }, null, 2),
              );
            return ok(
              entries.length === 0
                ? "No connections here."
                : entries.map(describeAccess).join("\n"),
            );
          }
          const connections = service.list();
          const threadsOn = await dependencies.threadsOn(
            connections.map((connection) => connection.id),
          );
          const toolReview = service.toolReview();
          if (input.options.json)
            return ok(
              JSON.stringify({ connections, threadsOn, toolReview }, null, 2),
            );
          return ok(
            connections.length === 0
              ? "No connections yet. Add one with `bb mcp-gateway add <url>`."
              : connections
                  .map(
                    (connection) =>
                      describeConnection(connection, threadsOn[connection.id]) +
                      reviewSuffix(toolReview[connection.id]),
                  )
                  .join("\n"),
          );
        },
      }),
      add: cliCommand({
        summary: "Connect a remote MCP server",
        positionals: [
          {
            name: "url",
            description: "The server's MCP address (http or https)",
            required: true,
          },
        ],
        options: {
          name: {
            type: "string",
            description: "Display name; defaults to the server's host name",
          },
          slug: {
            type: "string",
            description:
              "Short name that prefixes the server's tools, as in linear__create_issue: lowercase letters, digits and single underscores, at most 32 characters. Defaults to one made from the name",
            aliases: ["short-name"],
          },
          header: HEADER_OPTION,
          bearer: BEARER_OPTION,
          "ask-header": ASK_HEADER_OPTION,
          era: ERA_OPTION,
          home: ADD_HOME_OPTION,
          "this-thread-only": THIS_THREAD_ONLY_OPTION,
          off: {
            type: "boolean",
            description:
              "Off until turned on for a project or thread (`bb mcp-gateway access`)",
          },
          json: JSON_OPTION,
        },
        async run(input, context) {
          try {
            const { url } = input.positionals;
            const thread = await inThread(context);
            const asked = input.options["ask-header"] ?? [];
            if (thread !== null) {
              noSecretsFromThread(
                (input.options.header ?? []).length > 0 ||
                  input.options.bearer !== undefined,
              );
              const home = homeFromThread(
                input.options.home,
                thread.projectId,
                "a connection",
              );
              const name = input.options.name ?? new URL(url).hostname;
              return fromOutcome(
                await manage.add(thread, {
                  name,
                  url,
                  ...(input.options.slug === undefined
                    ? {}
                    : { slug: input.options.slug }),
                  ...(input.options.era === undefined
                    ? {}
                    : { era: input.options.era }),
                  secrets: askedHeaders(asked, name),
                  home,
                  ...(input.options["this-thread-only"] === true
                    ? { threads: "thread" as const }
                    : {}),
                  enabled: input.options.off !== true,
                  reason: null,
                }),
                input.options.json,
              );
            }
            needsThread(asked.length > 0);
            onlyThisThreadNeedsThread(input.options["this-thread-only"]);
            const headers = parseHeaders(
              input.options.header,
              input.options.bearer,
            );
            const { connection, probe } = await service.add({
              name: input.options.name ?? new URL(url).hostname,
              url,
              ...(input.options.slug === undefined
                ? {}
                : { slug: input.options.slug }),
              ...(input.options.era === undefined
                ? {}
                : { era: input.options.era }),
              ...(headers === undefined ? {} : { headers }),
              ...(input.options.home === undefined
                ? {}
                : { homeProjectId: homeOf(input.options.home) }),
              ...(input.options.off === true ? { enabled: false } : {}),
            });
            if (input.options.json)
              return ok(JSON.stringify({ connection, probe }, null, 2));
            return ok(
              `Added "${connection.name}" as ${connection.slug}.\n${describeProbe(probe)}`,
            );
          } catch (error) {
            if (error instanceof TypeError) {
              throw new PluginCliError(
                `"${input.positionals.url}" is not an address`,
                {
                  code: "invalid_input",
                  hint: "Give the server's full address, for example https://mcp.example.com/mcp.",
                },
              );
            }
            return refuse(error);
          }
        },
      }),
      update: cliCommand({
        summary: "Change a connection",
        positionals: [CONNECTION_POSITIONAL],
        options: {
          name: { type: "string", description: "New display name" },
          url: { type: "string", description: "New server address" },
          header: {
            ...HEADER_OPTION,
            description: `${HEADER_OPTION.description}. Replaces every stored header`,
          },
          bearer: BEARER_OPTION,
          "ask-header": ASK_HEADER_OPTION,
          "clear-headers": {
            type: "boolean",
            description: "Remove every stored header",
          },
          era: ERA_OPTION,
          home: HOME_OPTION,
          program: {
            type: "string",
            description:
              "For a local command: the new program. Any change to what it runs needs a new approval",
          },
          ...COMMAND_OPTIONS,
          "clear-args": {
            type: "boolean",
            description: "For a local command: run it without arguments",
          },
          "clear-env": {
            type: "boolean",
            description:
              "For a local command: give it no environment variables",
          },
          "home-dir": {
            type: "boolean",
            description: "For a local command: run it in the home directory",
          },
          "review-tool-changes": {
            type: "enum",
            values: ["on", "off"],
            description:
              "on (the default): hide tools the server adds or changes until a person approves them. off: agents get them at once",
          },
          json: JSON_OPTION,
        },
        constraints: [
          { kind: "at-most-one", options: ["arg", "clear-args"] },
          { kind: "at-most-one", options: ["env", "clear-env"] },
          { kind: "at-most-one", options: ["cwd", "home-dir"] },
          { kind: "at-most-one", options: ["clear-headers", "header"] },
          { kind: "at-most-one", options: ["clear-headers", "bearer"] },
          { kind: "at-most-one", options: ["clear-headers", "ask-header"] },
        ],
        async run(input, context) {
          try {
            const thread = await inThread(context);
            const changesCommand =
              input.options.program !== undefined ||
              (input.options.arg ?? []).length > 0 ||
              (input.options.env ?? []).length > 0 ||
              input.options.cwd !== undefined ||
              input.options.machine !== undefined ||
              input.options["clear-args"] === true ||
              input.options["clear-env"] === true ||
              input.options["home-dir"] === true;
            if (changesCommand) {
              const current = service.get(input.positionals.connection);
              if (current.command === null) {
                throw new PluginCliError(
                  `${current.name} connects to an address and runs no command`,
                  {
                    code: "invalid_input",
                    hint: "Use --url to change its address.",
                  },
                );
              }
              const spec = current.command;
              const machine =
                input.options.machine === undefined
                  ? { id: spec.hostId, name: await machineName(spec.hostId) }
                  : await machineOf(input.options.machine);
              const next = {
                command: input.options.program ?? spec.command,
                args:
                  input.options["clear-args"] === true
                    ? []
                    : (input.options.arg ?? []).length > 0
                      ? (input.options.arg ?? [])
                      : spec.args,
                cwd:
                  input.options["home-dir"] === true
                    ? null
                    : (input.options.cwd ?? spec.cwd),
                env:
                  input.options["clear-env"] === true
                    ? []
                    : (input.options.env ?? []).length > 0
                      ? (input.options.env ?? [])
                      : spec.env,
              };
              if (thread !== null) {
                return fromOutcome(
                  await manage.update(thread, {
                    connection: input.positionals.connection,
                    reason: null,
                    command: { machine: machine.id, ...next },
                  }),
                  input.options.json,
                );
              }
              const review = await service.reviewCommand({
                hostId: machine.id,
                ...next,
              });
              const connection = await service.update(
                input.positionals.connection,
                { command: review.spec },
              );
              const launch = connection.launch;
              return ok(
                input.options.json
                  ? JSON.stringify(
                      { connection, warnings: review.warnings },
                      null,
                      2,
                    )
                  : [
                      describeLaunch(
                        connection,
                        machine.name,
                        launch?.digest ?? review.digest,
                      ),
                      ...review.warnings,
                      launch?.approved === true
                        ? "Approved."
                        : `It runs nothing until you approve it: \`bb mcp-gateway approve ${connection.slug} --digest ${review.digest}\`.`,
                    ].join("\n"),
              );
            }
            const asked = input.options["ask-header"] ?? [];
            const reviewOption = input.options["review-tool-changes"];
            const reviewChanges =
              reviewOption === undefined ? undefined : reviewOption === "on";
            if (thread !== null) {
              noSecretsFromThread(
                (input.options.header ?? []).length > 0 ||
                  input.options.bearer !== undefined,
              );
              const current = service.get(input.positionals.connection);
              return fromOutcome(
                await manage.update(thread, {
                  connection: input.positionals.connection,
                  reason: null,
                  ...(input.options.name === undefined
                    ? {}
                    : { name: input.options.name }),
                  ...(input.options.url === undefined
                    ? {}
                    : { url: input.options.url }),
                  ...(input.options.era === undefined
                    ? {}
                    : { era: input.options.era }),
                  ...(input.options.home === undefined
                    ? {}
                    : { homeProjectId: homeOf(input.options.home) }),
                  ...(asked.length === 0
                    ? {}
                    : { secrets: askedHeaders(asked, current.name) }),
                  ...(input.options["clear-headers"] === true
                    ? { clearHeaders: true }
                    : {}),
                  ...(reviewChanges === undefined
                    ? {}
                    : { reviewToolChanges: reviewChanges }),
                }),
                input.options.json,
              );
            }
            needsThread(asked.length > 0);
            const headers = input.options["clear-headers"]
              ? {}
              : parseHeaders(input.options.header, input.options.bearer);
            const update = {
              ...(input.options.name === undefined
                ? {}
                : { name: input.options.name }),
              ...(input.options.url === undefined
                ? {}
                : { url: input.options.url }),
              ...(input.options.era === undefined
                ? {}
                : { era: input.options.era }),
              ...(input.options.home === undefined
                ? {}
                : { homeProjectId: homeOf(input.options.home) }),
              ...(headers === undefined ? {} : { headers }),
            };
            if (reviewChanges !== undefined) {
              service.setToolReview(
                input.positionals.connection,
                reviewChanges,
                "user:cli",
              );
            }
            const connection =
              Object.keys(update).length === 0 && reviewChanges !== undefined
                ? service.get(input.positionals.connection)
                : await service.update(input.positionals.connection, update);
            return ok(
              input.options.json
                ? JSON.stringify({ connection }, null, 2)
                : `Updated ${connection.slug}.`,
            );
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      "add-command": cliCommand({
        summary:
          "Connect an MCP server that runs as a command on a machine (stdio). It runs only after you approve it",
        positionals: [
          {
            name: "program",
            description:
              "The program to run: an absolute path, or a name found on the machine's PATH",
            required: true,
          },
        ],
        options: {
          ...COMMAND_OPTIONS,
          name: {
            type: "string",
            description: "Display name; defaults to the program's name",
          },
          slug: {
            type: "string",
            description:
              "Short name that prefixes the server's tools. Defaults to one made from the name",
            aliases: ["short-name"],
          },
          home: ADD_HOME_OPTION,
          "this-thread-only": THIS_THREAD_ONLY_OPTION,
          off: {
            type: "boolean",
            description:
              "Off until turned on for a project or thread (`bb mcp-gateway access`)",
          },
          json: JSON_OPTION,
        },
        async run(input, context) {
          try {
            const { program } = input.positionals;
            const name =
              input.options.name ?? (program.split(/[\\/]/u).pop() || program);
            const command = {
              ...(input.options.machine === undefined
                ? {}
                : { machine: input.options.machine }),
              command: program,
              args: input.options.arg ?? [],
              cwd: input.options.cwd ?? null,
              env: input.options.env ?? [],
            };
            const thread = await inThread(context);
            if (thread !== null) {
              return fromOutcome(
                await manage.add(thread, {
                  name,
                  command,
                  ...(input.options.slug === undefined
                    ? {}
                    : { slug: input.options.slug }),
                  home: homeFromThread(
                    input.options.home,
                    thread.projectId,
                    "a connection",
                  ),
                  ...(input.options["this-thread-only"] === true
                    ? { threads: "thread" as const }
                    : {}),
                  enabled: input.options.off !== true,
                  reason: null,
                }),
                input.options.json,
              );
            }
            onlyThisThreadNeedsThread(input.options["this-thread-only"]);
            if (input.options.machine === undefined) {
              throw new PluginCliError("Name the machine the command runs on", {
                code: "invalid_input",
                hint: "Pass --machine <name>; `bb mcp-gateway import --help` lists the machines.",
              });
            }
            const machine = await machineOf(input.options.machine);
            const review = await service.reviewCommand({
              hostId: machine.id,
              command: program,
              args: command.args,
              cwd: command.cwd,
              env: command.env,
            });
            const { connection } = await service.addCommand(
              {
                name,
                ...(input.options.slug === undefined
                  ? {}
                  : { slug: input.options.slug }),
                command: review.spec,
                ...(input.options.home === undefined
                  ? {}
                  : { homeProjectId: homeOf(input.options.home) }),
                ...(input.options.off === true ? { enabled: false } : {}),
              },
              null,
            );
            if (input.options.json)
              return ok(
                JSON.stringify(
                  {
                    connection,
                    digest: review.digest,
                    warnings: review.warnings,
                  },
                  null,
                  2,
                ),
              );
            return ok(
              [
                `Added "${connection.name}" as ${connection.slug}. It runs nothing until you approve it.`,
                describeLaunch(connection, machine.name, review.digest),
                ...review.warnings,
                `Approve it with \`bb mcp-gateway approve ${connection.slug} --digest ${review.digest}\`.`,
              ].join("\n"),
            );
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      approve: cliCommand({
        summary:
          "Show exactly what a local command runs, and approve it to run. From a thread, asks the person with a card",
        positionals: [CONNECTION_POSITIONAL],
        options: {
          digest: {
            type: "string",
            description:
              "The digest printed without it: approves only that exact command",
          },
          json: JSON_OPTION,
        },
        async run(input, context) {
          try {
            const thread = await inThread(context);
            if (thread !== null) {
              return fromOutcome(
                await manage.approveLaunch(thread, {
                  connection: input.positionals.connection,
                  reason: null,
                }),
                input.options.json,
              );
            }
            const connection = service.get(input.positionals.connection);
            const launch = connection.launch;
            if (connection.command === null || launch === null) {
              return ok(`${connection.name} runs no command.`);
            }
            const machine = await machineName(connection.command.hostId);
            if (input.options.digest === undefined) {
              return input.options.json
                ? ok(JSON.stringify({ connection }, null, 2))
                : ok(
                    [
                      describeLaunch(connection, machine, launch.digest),
                      launch.approved
                        ? "Approved."
                        : `Approve exactly this with \`bb mcp-gateway approve ${connection.slug} --digest ${launch.digest}\`.`,
                    ].join("\n"),
                  );
            }
            const { connection: approved, probe } = await service.approveLaunch(
              connection.id,
              input.options.digest,
              "user:cli",
            );
            if (input.options.json)
              return ok(
                JSON.stringify({ connection: approved, probe }, null, 2),
              );
            return ok(
              `Approved: ${approved.name} runs on ${machine}.\n${probe === null ? "" : describeProbe(probe)}`.trim(),
            );
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      revoke: cliCommand({
        summary:
          "Take back a local command's approval and stop it. It asks again before it next runs",
        positionals: [CONNECTION_POSITIONAL],
        options: { json: JSON_OPTION },
        async run(input) {
          try {
            const connection = await service.revokeLaunch(
              input.positionals.connection,
            );
            return ok(
              input.options.json
                ? JSON.stringify({ connection }, null, 2)
                : `${connection.slug} is stopped and needs approval again.`,
            );
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      "set-env": cliCommand({
        summary:
          "Enter the value of one of a local command's environment variables, from a terminal",
        positionals: [
          CONNECTION_POSITIONAL,
          {
            name: "name",
            description: "The variable's name, as the connection lists it",
            required: true,
          },
        ],
        options: {
          value: {
            type: "string",
            stdin: true,
            description:
              "The value. Pipe it with --value-stdin to keep it out of the process list",
          },
          json: JSON_OPTION,
        },
        async run(input, context) {
          try {
            const thread = await inThread(context);
            if (thread !== null) {
              throw new PluginCliError(
                "From a thread, values are typed by the person, not passed on the command line",
                {
                  code: "secret_in_thread",
                  hint: "Run `bb mcp-gateway approve <connection>`: the card asks the person for any missing value.",
                },
              );
            }
            if (input.options.value === undefined) {
              throw new PluginCliError("Give the value", {
                code: "invalid_input",
                hint: 'Pipe it: printf %s "$VALUE" | bb mcp-gateway set-env <connection> <name> --value-stdin.',
              });
            }
            const connection = await service.setEnvValues(
              input.positionals.connection,
              { [input.positionals.name]: input.options.value },
            );
            return ok(
              input.options.json
                ? JSON.stringify({ connection }, null, 2)
                : `Saved ${input.positionals.name} for ${connection.slug}.`,
            );
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      logs: cliCommand({
        summary:
          "Show what a local command wrote to stderr lately, and when it started and stopped. Values are hidden",
        positionals: [CONNECTION_POSITIONAL],
        options: { json: JSON_OPTION },
        async run(input) {
          try {
            const lines = service.logs(input.positionals.connection);
            return ok(
              input.options.json
                ? JSON.stringify({ lines }, null, 2)
                : lines.length === 0
                  ? "Nothing logged yet."
                  : lines.join("\n"),
            );
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      access: cliCommand({
        summary:
          "Show who can use a connection, or switch it on or off for one project or thread",
        positionals: [CONNECTION_POSITIONAL],
        options: {
          project: {
            type: "string",
            description: "The project to switch it for",
          },
          thread: {
            type: "string",
            description: "The thread to switch it for",
          },
          set: {
            type: "enum",
            values: SWITCH_VALUES,
            description:
              "on or off for that project or thread, or default to follow the connection (and, for a thread, its project)",
          },
          json: JSON_OPTION,
        },
        constraints: [{ kind: "at-most-one", options: ["project", "thread"] }],
        async run(input, context) {
          try {
            const { project, thread, set } = input.options;
            const caller = await inThread(context);
            if (caller !== null && set !== undefined) {
              const override = set === "default" ? null : set;
              if (project !== undefined || thread !== undefined) {
                return fromOutcome(
                  await manage.update(caller, {
                    connection: input.positionals.connection,
                    reason: null,
                    ...(project === undefined
                      ? {}
                      : { project: { projectId: project, override } }),
                    ...(thread === undefined
                      ? {}
                      : { thread: { threadId: thread, override } }),
                  }),
                  input.options.json,
                );
              }
            }
            const target =
              project !== undefined
                ? { kind: "project" as const, id: project }
                : thread !== undefined
                  ? { kind: "thread" as const, id: thread }
                  : null;
            if ((target === null) !== (set === undefined)) {
              throw new PluginCliError(
                "--set needs --project or --thread, and they need --set",
                {
                  code: "invalid_input",
                  hint: "For example: bb mcp-gateway access linear --project proj_abc --set off",
                },
              );
            }
            const connection =
              target === null || set === undefined
                ? service.get(input.positionals.connection)
                : service.setAccess(
                    input.positionals.connection,
                    target,
                    set === "default" ? null : set,
                  );
            if (input.options.json)
              return ok(JSON.stringify({ connection }, null, 2));
            const lines = [
              `${connection.slug}: ${connection.homeProjectId === null ? "every project" : `project ${connection.homeProjectId} only`}, ${connection.enabled ? "on" : "off"} unless switched`,
              ...connection.projects.map(
                (entry) =>
                  `  project ${entry.projectId}: ${entry.enabled ? "on" : "off"}`,
              ),
            ];
            return ok(lines.join("\n"));
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      tool: cliCommand({
        summary: "Switch one tool of a connection on or off for every agent",
        positionals: [
          CONNECTION_POSITIONAL,
          {
            name: "tool",
            description: "The tool's own name, as the server calls it",
            required: true,
          },
          {
            name: "state",
            description: "on or off",
            required: true,
          },
        ],
        options: { json: JSON_OPTION },
        async run(input, context) {
          try {
            const { state } = input.positionals;
            if (state !== "on" && state !== "off") {
              throw new PluginCliError(`"${state}" is not on or off`, {
                code: "invalid_input",
                hint: "For example: bb mcp-gateway tool linear delete_issue off",
              });
            }
            const thread = await inThread(context);
            if (thread !== null) {
              return fromOutcome(
                await manage.update(thread, {
                  connection: input.positionals.connection,
                  reason: null,
                  ...(state === "on"
                    ? { toolsOn: [input.positionals.tool] }
                    : { toolsOff: [input.positionals.tool] }),
                }),
                input.options.json,
              );
            }
            const connection = service.setTool(
              input.positionals.connection,
              input.positionals.tool,
              state === "on",
            );
            return ok(
              input.options.json
                ? JSON.stringify({ connection }, null, 2)
                : `${connection.slug}: ${input.positionals.tool} is ${state}.`,
            );
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      "ask-first": cliCommand({
        summary:
          "Make bb ask the person before an agent calls a connection's tools, or one tool",
        positionals: [
          CONNECTION_POSITIONAL,
          {
            name: "state",
            description: "on or off; leave it out to show the setting",
            required: false,
          },
        ],
        options: {
          tool: {
            type: "string",
            description:
              "Only this tool, by the server's own name; without it, every tool of the connection",
          },
          json: JSON_OPTION,
        },
        async run(input, context) {
          try {
            const { connection, state } = input.positionals;
            const tool = input.options.tool ?? null;
            const show = (found: { connection: boolean; tools: string[] }) =>
              ok(
                input.options.json
                  ? JSON.stringify(found, null, 2)
                  : found.connection
                    ? `${connection}: bb asks before every call.`
                    : found.tools.length === 0
                      ? `${connection}: bb does not ask before calls.`
                      : `${connection}: bb asks before calls to ${found.tools.join(", ")}.`,
              );
            if (state === undefined) return show(controls.askFirst(connection));
            if (state !== "on" && state !== "off") {
              throw new PluginCliError(`"${state}" is not on or off`, {
                code: "invalid_input",
                hint: "For example: bb mcp-gateway ask-first linear on --tool delete_issue",
              });
            }
            if (state === "off" && (await inThread(context)) !== null) {
              throw new PluginCliError(
                "Only the person can stop bb asking first. They can change it on the connection's Tools tab in Settings → MCP connections.",
                { code: "not_from_a_thread" },
              );
            }
            return show(controls.setAskFirst(connection, tool, state === "on"));
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      manage: cliCommand({
        summary:
          "Show or set what agents in a thread may change about MCP connections: off, ask or allow",
        positionals: [
          {
            name: "setting",
            description:
              "off (no changes), ask (a card for each change, the default) or allow (add and remove this project's connections without a card); leave it out to show the setting",
            required: false,
          },
        ],
        options: {
          thread: {
            type: "string",
            description: "The thread; from inside a thread, that thread",
          },
          json: JSON_OPTION,
        },
        async run(input, context) {
          try {
            const own = await inThread(context);
            const threadId = input.options.thread ?? own?.threadId ?? null;
            if (threadId === null) {
              throw new PluginCliError("Name the thread with --thread.", {
                code: "invalid_input",
              });
            }
            const { setting } = input.positionals;
            const show = (management: Management) =>
              ok(
                input.options.json
                  ? JSON.stringify({ threadId, management }, null, 2)
                  : `${threadId}: ${management}.`,
              );
            if (setting === undefined) {
              return show(controls.management(threadId));
            }
            const parsed = managementSchema.safeParse(setting);
            if (!parsed.success) {
              throw new PluginCliError(
                `"${setting}" is not off, ask or allow`,
                {
                  code: "invalid_input",
                },
              );
            }
            if (
              own !== null &&
              MANAGEMENT_RANK[parsed.data] >
                MANAGEMENT_RANK[controls.management(threadId)]
            ) {
              throw new PluginCliError(
                "From a thread this can only be lowered. The person can raise it in the thread's MCP connections section.",
                { code: "not_from_a_thread" },
              );
            }
            return show(controls.setManagement(threadId, parsed.data));
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      review: cliCommand({
        summary:
          "Approve, or keep hidden, the tools a server added or changed since a person last reviewed them",
        positionals: [CONNECTION_POSITIONAL],
        options: {
          tool: {
            type: "string",
            repeatable: true,
            description:
              "Only this tool, by the server's own name. Repeat it for more; leave it out for every waiting change",
          },
          approve: {
            type: "boolean",
            description: "Let agents use the tools as they are now",
          },
          "keep-hidden": {
            type: "boolean",
            description:
              "Keep the tools hidden and stop the reminder until the server changes them again",
          },
          json: JSON_OPTION,
        },
        constraints: [
          { kind: "exactly-one", options: ["approve", "keep-hidden"] },
        ],
        async run(input, context) {
          try {
            const decision =
              input.options.approve === true ? "approve" : "keep-hidden";
            const wanted = input.options.tool ?? [];
            const thread = await inThread(context);
            if (thread !== null) {
              return fromOutcome(
                await manage.reviewTools(thread, {
                  connection: input.positionals.connection,
                  decision,
                  tools: wanted.length === 0 ? null : wanted,
                  reason: null,
                }),
                input.options.json,
              );
            }
            const changes = await service.toolChanges(
              input.positionals.connection,
            );
            const missing = wanted.filter(
              (tool) => !changes.some((change) => change.tool === tool),
            );
            if (missing.length > 0) {
              throw new PluginCliError(
                `No change waits for review for ${missing.join(", ")}`,
                {
                  code: "invalid_input",
                  hint: `bb mcp-gateway tools ${input.positionals.connection} --pending lists the waiting changes.`,
                },
              );
            }
            const picks = changes
              .filter(
                (change) => wanted.length === 0 || wanted.includes(change.tool),
              )
              .map((change) => ({ tool: change.tool, digest: change.digest }));
            const result = service.reviewTools(
              input.positionals.connection,
              decision,
              picks,
              "user:cli",
            );
            if (input.options.json) {
              return ok(
                JSON.stringify(
                  {
                    connection: result.connection.slug,
                    decision,
                    tools: result.tools,
                  },
                  null,
                  2,
                ),
              );
            }
            return ok(
              result.tools.length === 0
                ? `${result.connection.slug}: no tool changes wait for review.`
                : `${result.connection.slug}: ${decision === "approve" ? "approved" : "kept hidden"} ${result.tools.join(", ")}.`,
            );
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      enable: cliCommand({
        summary: "Offer a connection's tools to agents again",
        positionals: [CONNECTION_POSITIONAL],
        options: { json: JSON_OPTION },
        async run(input, context) {
          try {
            const thread = await inThread(context);
            if (thread !== null) {
              return fromOutcome(
                await manage.update(thread, {
                  connection: input.positionals.connection,
                  reason: null,
                  enabled: true,
                }),
                input.options.json,
              );
            }
            const connection = await service.update(
              input.positionals.connection,
              { enabled: true },
            );
            return ok(
              input.options.json
                ? JSON.stringify({ connection }, null, 2)
                : `${connection.slug} is on.`,
            );
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      disable: cliCommand({
        summary: "Stop offering a connection's tools without removing it",
        positionals: [CONNECTION_POSITIONAL],
        options: { json: JSON_OPTION },
        async run(input) {
          try {
            const connection = await service.update(
              input.positionals.connection,
              { enabled: false },
            );
            return ok(
              input.options.json
                ? JSON.stringify({ connection }, null, 2)
                : `${connection.slug} is off.`,
            );
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      remove: cliCommand({
        summary: "Remove a connection and its stored headers",
        positionals: [CONNECTION_POSITIONAL],
        options: { json: JSON_OPTION },
        async run(input, context) {
          try {
            const thread = await inThread(context);
            if (thread !== null) {
              return fromOutcome(
                await manage.remove(thread, {
                  connection: input.positionals.connection,
                  reason: null,
                }),
                input.options.json,
              );
            }
            const connection = await service.remove(
              input.positionals.connection,
            );
            return ok(
              input.options.json
                ? JSON.stringify({ removed: connection.id }, null, 2)
                : `Removed ${connection.slug}.`,
            );
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      test: cliCommand({
        summary: "Check that a connection's server answers",
        positionals: [CONNECTION_POSITIONAL],
        options: { json: JSON_OPTION },
        async run(input) {
          try {
            const probe = await service.test(input.positionals.connection);
            return {
              exitCode: probe.ok ? 0 : 1,
              stdout: input.options.json
                ? JSON.stringify(probe, null, 2)
                : describeProbe(probe),
            };
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      tools: cliCommand({
        summary: "List the tools agents can call",
        positionals: [
          {
            ...CONNECTION_POSITIONAL,
            required: false,
            description: "Only this connection's tools",
          },
        ],
        options: {
          pending: {
            type: "boolean",
            description:
              "Show the tools the server added or changed that wait for a person's review, with what changed",
          },
          json: JSON_OPTION,
        },
        async run(input, context) {
          try {
            if (input.options.pending === true) {
              return await pendingChanges(
                input.positionals.connection,
                context,
                input.options.json,
              );
            }
            const listing = await service.tools(input.positionals.connection, {
              threadId: context.threadId ?? null,
              projectId: context.projectId ?? null,
            });
            if (input.options.json) return ok(JSON.stringify(listing, null, 2));
            const lines = listing.tools.map((tool) =>
              `${tool.name}  ${(tool.description ?? "").split("\n")[0] ?? ""}`.trimEnd(),
            );
            for (const failure of listing.failed) {
              lines.push(
                `${failure.connection}: not reachable (${failure.error})`,
              );
            }
            for (const group of listing.waiting ?? []) {
              lines.push(waitingLine(group));
            }
            return ok(lines.length === 0 ? "No tools." : lines.join("\n"));
          } catch (error) {
            return refuse(error);
          }
        },
      }),
      call: cliCommand({
        summary: "Call a tool by the name `bb mcp-gateway tools` shows",
        positionals: [
          {
            name: "tool",
            description: "Tool name, such as linear__create_issue",
            required: true,
          },
        ],
        options: {
          args: {
            type: "string",
            description:
              "The tool's arguments as a JSON object. Defaults to {}",
            aliases: ["arguments", "input"],
          },
          json: JSON_OPTION,
        },
        async run(input, context) {
          let args: Record<string, unknown> = {};
          if (input.options.args !== undefined) {
            let parsed: unknown;
            try {
              parsed = JSON.parse(input.options.args);
            } catch {
              parsed = undefined;
            }
            const object = jsonObjectSchema.safeParse(parsed);
            if (!object.success) {
              throw new PluginCliError("--args is not a JSON object", {
                code: "invalid_input",
                hint: `Pass the arguments as JSON, for example --args '{"text":"hi"}'.`,
              });
            }
            args = object.data;
          }
          const threadId = context.threadId ?? null;
          const result = await gateway.callTool({
            name: input.positionals.tool,
            arguments: args,
            principal: {
              tokenId: threadId === null ? "cli" : `thread:${threadId}`,
              threadId,
              projectId: context.projectId ?? null,
              hostId: null,
            },
            signal: context.signal ?? new AbortController().signal,
          });
          const text = result.content
            .map((block) =>
              block.type === "text" ? block.text : `[${block.type}]`,
            )
            .join("\n");
          return {
            exitCode: result.isError === true ? 1 : 0,
            stdout: input.options.json ? JSON.stringify(result, null, 2) : text,
          };
        },
      }),
      resources: cliCommand({
        summary:
          "List the resources, resource templates and prompts agents can use",
        positionals: [
          {
            ...CONNECTION_POSITIONAL,
            required: false,
            description: "Only this connection's",
          },
        ],
        options: { json: JSON_OPTION },
        async run(input, context) {
          const scope = {
            threadId: context.threadId ?? null,
            projectId: context.projectId ?? null,
          };
          const only = input.positionals.connection;
          const [listed, prompted] = await Promise.all([
            gateway.listResources(scope),
            gateway.listPrompts(scope),
          ]);
          const mine = <T extends { connection: { slug: string } }>(
            entries: T[],
          ): T[] =>
            only === undefined
              ? entries
              : entries.filter((entry) => entry.connection.slug === only);
          const failed = [...listed.failed, ...prompted.failed].filter(
            (entry, index, all) =>
              (only === undefined || entry.slug === only) &&
              all.findIndex((other) => other.slug === entry.slug) === index,
          );
          const listing = {
            resources: mine(listed.resources).map((entry) => entry.item),
            templates: mine(listed.templates).map((entry) => entry.item),
            prompts: mine(prompted.prompts).map((entry) => entry.item),
            failed: failed.map((entry) => ({
              connection: entry.slug,
              error: entry.error,
            })),
          };
          if (input.options.json) return ok(JSON.stringify(listing, null, 2));
          const line = (name: string, description: string | undefined) =>
            `${name}  ${(description ?? "").split("\n")[0] ?? ""}`.trimEnd();
          const lines = [
            ...listing.resources.map((item) =>
              line(item.uri, item.description ?? item.name),
            ),
            ...listing.templates.map((item) =>
              line(item.uriTemplate, item.description ?? item.name),
            ),
            ...listing.prompts.map((item) =>
              line(`prompt ${item.name}`, item.description),
            ),
            ...listing.failed.map(
              (entry) => `${entry.connection}: not reachable (${entry.error})`,
            ),
          ];
          return ok(
            lines.length === 0 ? "No resources or prompts." : lines.join("\n"),
          );
        },
      }),
      skills: cliCommand({
        summary: "List the skills of the connections, or of one connection",
        positionals: [
          {
            ...CONNECTION_POSITIONAL,
            required: false,
            description: "Only this connection's",
          },
        ],
        options: { json: JSON_OPTION },
        async run(input, context) {
          const only = input.positionals.connection;
          if (only !== undefined) {
            const connection = refusing(() => service.get(only));
            const listed = await skills.ofConnection({
              id: connection.id,
              slug: connection.slug,
              name: connection.name,
            });
            if (input.options.json) return ok(JSON.stringify(listed, null, 2));
            const lines = listed.skills.map((skill) =>
              `${exposedUri(connection.slug, skill.uri)}  ${skill.description.split("\n")[0] ?? ""}`.trimEnd(),
            );
            if (listed.error !== null) {
              lines.push(`${connection.slug}: not reachable (${listed.error})`);
            }
            return ok(lines.length === 0 ? "No skills." : lines.join("\n"));
          }
          const threadId = context.threadId ?? null;
          const { skills: listed, failed } = await skills.list({
            tokenId: threadId === null ? "cli" : `thread:${threadId}`,
            threadId,
            projectId: context.projectId ?? null,
            hostId: null,
          });
          if (input.options.json) {
            return ok(JSON.stringify({ skills: listed, failed }, null, 2));
          }
          const lines = [
            ...listed.map((skill) =>
              `${skill.skill}  ${skill.description.split("\n")[0] ?? ""}`.trimEnd(),
            ),
            ...failed.map(
              (entry) => `${entry.slug}: not reachable (${entry.error})`,
            ),
          ];
          return ok(lines.length === 0 ? "No skills." : lines.join("\n"));
        },
      }),
      "load-skill": cliCommand({
        summary: "Print a connection's skill",
        positionals: [
          {
            name: "skill",
            description:
              "The skill's address from `bb mcp-gateway skills`, such as skill://docs/refunds/SKILL.md",
            required: true,
          },
        ],
        async run(input, context) {
          const outcome = await skills.load(
            {
              threadId: context.threadId ?? null,
              projectId: context.projectId ?? null,
              via: "command",
            },
            { skill: input.positionals.skill },
            context.signal ?? new AbortController().signal,
          );
          if (outcome.status !== "loaded") {
            throw new PluginCliError(outcome.message, {
              code: "skill_not_loaded",
              hint: "Run `bb mcp-gateway skills` for the addresses.",
            });
          }
          return ok(outcome.text);
        },
      }),
      read: cliCommand({
        summary:
          "Read a resource by the address `bb mcp-gateway resources` shows",
        positionals: [
          {
            name: "uri",
            description:
              "The resource's address, such as docs+file:///README.md",
            required: true,
          },
        ],
        options: { json: JSON_OPTION },
        async run(input, context) {
          const threadId = context.threadId ?? null;
          try {
            const result = await gateway.readResource({
              uri: input.positionals.uri,
              principal: {
                tokenId: threadId === null ? "cli" : `thread:${threadId}`,
                threadId,
                projectId: context.projectId ?? null,
                hostId: null,
              },
              signal: context.signal ?? new AbortController().signal,
            });
            if (input.options.json) return ok(JSON.stringify(result, null, 2));
            return ok(
              result.contents
                .map((entry) =>
                  "text" in entry
                    ? entry.text
                    : `[${entry.mimeType ?? "binary"} content of ${entry.uri}]`,
                )
                .join("\n"),
            );
          } catch (error) {
            throw new PluginCliError(
              error instanceof Error ? error.message : String(error),
              {
                code: "read_failed",
                hint: "Run `bb mcp-gateway resources` for the addresses you can read.",
              },
            );
          }
        },
      }),
      prompt: cliCommand({
        summary: "Get a prompt by the name `bb mcp-gateway resources` shows",
        positionals: [
          {
            name: "prompt",
            description: "Prompt name, such as sentry__triage",
            required: true,
          },
        ],
        options: {
          args: {
            type: "string",
            description:
              "The prompt's arguments as a JSON object of strings. Defaults to {}",
            aliases: ["arguments"],
          },
          json: JSON_OPTION,
        },
        async run(input, context) {
          let args: Record<string, string> = {};
          if (input.options.args !== undefined) {
            let parsed: unknown;
            try {
              parsed = JSON.parse(input.options.args);
            } catch {
              parsed = undefined;
            }
            const object = z.record(z.string(), z.string()).safeParse(parsed);
            if (!object.success) {
              throw new PluginCliError(
                "--args is not a JSON object of strings",
                {
                  code: "invalid_input",
                  hint: `Pass the arguments as JSON, for example --args '{"who":"Ada"}'.`,
                },
              );
            }
            args = object.data;
          }
          const threadId = context.threadId ?? null;
          try {
            const result = await gateway.getPrompt({
              name: input.positionals.prompt,
              arguments: args,
              principal: {
                tokenId: threadId === null ? "cli" : `thread:${threadId}`,
                threadId,
                projectId: context.projectId ?? null,
                hostId: null,
              },
              signal: context.signal ?? new AbortController().signal,
            });
            if (input.options.json) return ok(JSON.stringify(result, null, 2));
            return ok(
              result.messages
                .map(
                  (message) =>
                    `${message.role}: ${
                      message.content.type === "text"
                        ? message.content.text
                        : `[${message.content.type}]`
                    }`,
                )
                .join("\n"),
            );
          } catch (error) {
            throw new PluginCliError(
              error instanceof Error ? error.message : String(error),
              {
                code: "prompt_failed",
                hint: "Run `bb mcp-gateway resources` for the prompts you can get.",
              },
            );
          }
        },
      }),
      token: cliCommand({
        summary:
          "Print the address and a short-lived token for pointing an MCP client at the gateway by hand",
        options: {
          thread: {
            type: "string",
            description:
              "The thread the client works for; defaults to the calling thread, or none",
          },
          ttl: {
            type: "duration",
            defaultUnit: "m",
            min: 1_000,
            max: CLI_TOKEN_TTL_MAX_MS,
            default: TOKEN_TTL_DEFAULT_MS,
            description:
              "How long the token lasts, from 1s to 24h. Defaults to 1h",
          },
          name: {
            type: "string",
            description:
              "A name for the client, shown by `bb mcp-gateway tokens`. Defaults to CLI",
          },
          json: JSON_OPTION,
        },
        async run(input, context) {
          const ttlMs = input.options.ttl;
          const name = input.options.name?.trim() || null;
          const threadId = input.options.thread ?? context.threadId ?? null;
          const projectId =
            input.options.thread === undefined
              ? (context.projectId ?? null)
              : await dependencies.projectOfThread(input.options.thread);
          const minted = tokens.mint({
            threadId,
            projectId,
            hostId: null,
            ttlMs,
            name,
          });
          const url = dependencies.endpoint();
          if (input.options.json) {
            return ok(
              JSON.stringify(
                {
                  url,
                  header: TOKEN_HEADER,
                  token: minted.token,
                  id: minted.id,
                  name,
                  threadId,
                  ttlMs,
                  expiresAt: at(minted.expiresAt),
                },
                null,
                2,
              ),
            );
          }
          return ok(
            [
              `Address: ${url}`,
              `Header:  ${TOKEN_HEADER}: ${minted.token}`,
              "One connection only: add ?connection=<short name> to the address.",
              `Token id ${minted.id}, expires ${at(minted.expiresAt)}. \`bb mcp-gateway revoke-token ${minted.id}\` ends it sooner.`,
            ].join("\n"),
          );
        },
      }),
      tokens: cliCommand({
        summary:
          "List the tokens `bb mcp-gateway token` printed that have not expired yet, without their secrets",
        options: { json: JSON_OPTION },
        run(input) {
          const listed = tokens.listCli();
          if (input.options.json) {
            return ok(
              JSON.stringify(
                {
                  tokens: listed.map((token) => ({
                    id: token.id,
                    name: token.name ?? "CLI",
                    scope: {
                      threadId: token.threadId,
                      projectId: token.projectId,
                    },
                    createdAt: at(token.createdAt),
                    expiresAt: at(token.expiresAt),
                    lastUsedAt: at(token.lastUsedAt),
                    revokedAt: at(token.revokedAt),
                  })),
                },
                null,
                2,
              ),
            );
          }
          return ok(
            listed.length === 0
              ? "No tokens."
              : listed.map(describeToken).join("\n"),
          );
        },
      }),
      "revoke-token": cliCommand({
        summary:
          "Revoke a token `bb mcp-gateway token` printed, and end its calls and sessions in flight",
        positionals: [
          {
            name: "id",
            description: "The token's id, from `bb mcp-gateway tokens`",
            required: true,
          },
        ],
        options: { json: JSON_OPTION },
        async run(input, context) {
          if (context.threadId !== undefined) {
            throw new PluginCliError(
              "Only the person can revoke a gateway token, not an agent in a thread",
              {
                code: "forbidden",
                hint: "Run `bb mcp-gateway revoke-token <id>` in a terminal outside bb's threads.",
              },
            );
          }
          const { id } = input.positionals;
          const outcome = tokens.revokeCli(id);
          if (outcome === "not_found") {
            throw new PluginCliError(`No token "${id}" that has not expired`, {
              code: "token_not_found",
              hint: "Run `bb mcp-gateway tokens` to see the tokens.",
            });
          }
          const ended = outcome === "revoked" ? await gateway.endToken(id) : 0;
          if (input.options.json) {
            return ok(JSON.stringify({ id, outcome, ended }, null, 2));
          }
          return ok(
            outcome === "already_revoked"
              ? `Token ${id} was already revoked.`
              : `Revoked token ${id}. Ended ${ended} ${ended === 1 ? "call or session" : "calls and sessions"} in flight.`,
          );
        },
      }),
      import: importCommand(
        dependencies.imports,
        dependencies.machines,
        dependencies.needsValues,
        async (context, request) => {
          const thread = await inThread(context);
          if (thread === null) return null;
          const home = homeFromThread(
            request.home,
            thread.projectId,
            "an import",
          );
          return fromOutcome(
            await manage.importConnections(thread, {
              place: request.place,
              ...(request.keys === "all"
                ? { all: true }
                : { names: request.keys }),
              home,
              ...(request.thisThreadOnly ? { threads: "thread" as const } : {}),
              enabled: request.enabled,
              reason: null,
            }),
            request.json,
          );
        },
      ),
      ...signInCommands(dependencies.signIn),
    },
  });
}
