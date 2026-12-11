import type { BbPluginApi, PluginAgentToolResult } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { secretSpecSchema } from "./manage.js";
import type { Manage, ManageContext, ManageOutcome } from "./manage.js";

export const MANAGE_TOOL_NAMES = [
  "bb_mcp_add_connection",
  "bb_mcp_import_connections",
  "bb_mcp_update_connection",
  "bb_mcp_sign_in",
  "bb_mcp_remove_connection",
] as const;

const MANAGE_TOOLS: ReadonlySet<string> = new Set(MANAGE_TOOL_NAMES);

export function isManageToolName(name: string): boolean {
  return MANAGE_TOOLS.has(name);
}

const SECRETS_DESCRIPTION =
  "Headers whose values the person types into a masked form after approving, for example " +
  '[{ "kind": "header", "name": "Authorization", "description": "Linear API key" }]. ' +
  "Never put a key, token or password in any argument, and never ask the person for one in chat.";
const clientCredentialsSchema = z
  .enum(["secret", "private_key"])
  .optional()
  .describe(
    "For a server that signs bb in as a machine (OAuth client credentials, no person signs in): after approving, the person types a client ID and a client secret (secret) or private key (private_key) into a masked form. " +
      "A machine sign-in acts for bb, not for a person: every agent that can use this connection (see Who can use it) acts with these credentials. Never put a value here.",
  );
const REASON_DESCRIPTION =
  "One sentence for the person on why, shown on the card.";
const reasonSchema = z.string().trim().min(1).max(500);
const AUDIENCE_DESCRIPTION =
  "By default it is for every thread in every project; the card lets the person narrow it to this project or this thread before approving.";
const commandSchema = z
  .strictObject({
    machine: z
      .string()
      .optional()
      .describe(
        "The machine to run it on (name or id). Default: this thread's machine.",
      ),
    program: z
      .string()
      .min(1)
      .describe(
        "The program, for example npx or /usr/local/bin/my-server. bb finds its full path on that machine.",
      ),
    args: z
      .array(z.string())
      .max(256)
      .optional()
      .describe(
        "Its arguments, one per entry. Nothing is expanded: no shell, no $VARS.",
      ),
    cwd: z
      .string()
      .optional()
      .describe("Absolute working directory. Default: the home directory."),
    env: z
      .array(z.string())
      .max(64)
      .optional()
      .describe(
        "Names of environment variables it needs. The person types the values into a masked card; never put a value here.",
      ),
  })
  .describe(
    "A local MCP server that speaks MCP over stdio: bb runs this command on a machine. Running it needs the person's approval of the exact command, which the card shows.",
  );

function toCommandRequest(input: z.infer<typeof commandSchema>) {
  return {
    command: input.program,
    ...(input.machine === undefined ? {} : { machine: input.machine }),
    ...(input.args === undefined ? {} : { args: input.args }),
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    ...(input.env === undefined ? {} : { env: input.env }),
  };
}

const homeSchema = z
  .enum(["global", "project"])
  .optional()
  .describe(
    "global (default): every project. project: only this thread's project. The person can change it on the card.",
  );
const thisThreadOnlySchema = z
  .boolean()
  .optional()
  .describe(
    "true: propose it for this thread only. Default false: every thread. The person can change it on the card.",
  );

export function toToolResult(outcome: ManageOutcome): PluginAgentToolResult {
  const text = JSON.stringify(
    {
      status: outcome.status,
      message: outcome.message,
      ...(outcome.details ?? {}),
    },
    null,
    2,
  );
  return outcome.status === "refused"
    ? { content: [{ type: "text", text }], isError: true }
    : text;
}

function failure(error: unknown): PluginAgentToolResult {
  return {
    content: [
      {
        type: "text",
        text: error instanceof Error ? error.message : String(error),
      },
    ],
    isError: true,
  };
}

function contextOf(context: {
  threadId: string;
  projectId: string;
  signal: AbortSignal;
}): ManageContext {
  return {
    threadId: context.threadId,
    projectId: context.projectId,
    signal: context.signal,
    via: "tool",
  };
}

async function run(
  work: () => Promise<ManageOutcome>,
): Promise<PluginAgentToolResult> {
  try {
    return toToolResult(await work());
  } catch (error) {
    return failure(error);
  }
}

export function registerManageTools(
  bb: Pick<BbPluginApi, "agents">,
  manage: Manage,
): void {
  bb.agents.registerTool({
    name: "bb_mcp_add_connection",
    description:
      "Ask the person to connect an MCP server to bb: a remote one by url, or a local one by command, which bb runs on a machine. " +
      "bb shows them a card with exactly what will be added and, for a command, exactly what will run; " +
      `nothing is added until they approve. ${AUDIENCE_DESCRIPTION} ` +
      "If the server needs an API key, declare it in secrets and the person types it into a masked form; " +
      "if it uses OAuth, declare nothing: the person signs in after approving. " +
      "The result arrives later as a message: do not call again while waiting.",
    parameters: z.strictObject({
      name: z.string().describe("Display name, for example Linear."),
      url: z
        .string()
        .optional()
        .describe(
          "The server's MCP address (http or https). Give this or command.",
        ),
      command: commandSchema.optional(),
      slug: z
        .string()
        .optional()
        .describe(
          "Short name that prefixes its tools (linear__create_issue). Defaults to one made from the name.",
        ),
      secrets: z
        .array(secretSpecSchema)
        .max(8)
        .optional()
        .describe(SECRETS_DESCRIPTION),
      clientCredentials: clientCredentialsSchema,
      home: homeSchema,
      thisThreadOnly: thisThreadOnlySchema,
      reason: reasonSchema.describe(REASON_DESCRIPTION),
    }),
    presentation: {
      label: {
        pending: "Asking to add an MCP connection",
        completed: "Asked to add an MCP connection",
      },
    },
    execute: (input, context) =>
      run(() =>
        manage.add(contextOf(context), {
          name: input.name,
          ...(input.url === undefined ? {} : { url: input.url }),
          ...(input.command === undefined
            ? {}
            : { command: toCommandRequest(input.command) }),
          ...(input.slug === undefined ? {} : { slug: input.slug }),
          ...(input.secrets === undefined ? {} : { secrets: input.secrets }),
          ...(input.clientCredentials === undefined
            ? {}
            : { clientCredentials: input.clientCredentials }),
          ...(input.home === undefined ? {} : { home: input.home }),
          ...(input.thisThreadOnly === true
            ? { threads: "thread" as const }
            : {}),
          reason: input.reason,
        }),
      ),
  });

  bb.agents.registerTool({
    name: "bb_mcp_import_connections",
    description:
      "Find the MCP servers other agents (Claude Code, Codex, OpenCode, Gemini, .mcp.json) have configured on a machine. A thread without an environment must pass machine (and optionally projectPath). " +
      "or ask the person to import some into bb. Without names it only lists what it found. With names bb shows the person one card " +
      "listing exactly those servers and imports them if they approve; the result then arrives later as a message. " +
      `${AUDIENCE_DESCRIPTION} ` +
      "Values the configs reference (keys) are entered by the person, never copied by you.",
    parameters: z.strictObject({
      machine: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Machine name or ID to scan; required for a thread without an environment.",
        ),
      projectPath: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Absolute project directory on the selected machine for project-level configurations.",
        ),
      from: z
        .string()
        .optional()
        .describe(
          "Only servers from this agent or file, for example claude-code, codex or mcp-json.",
        ),
      names: z
        .array(z.string().min(1))
        .max(50)
        .optional()
        .describe(
          "Names (or keys) of found servers to import, as the listing shows them.",
        ),
      home: homeSchema,
      thisThreadOnly: thisThreadOnlySchema,
      reason: reasonSchema.optional().describe(REASON_DESCRIPTION),
    }),
    presentation: {
      label: {
        pending: "Looking for MCP servers to import",
        completed: "Looked for MCP servers to import",
      },
    },
    execute: (input, context) =>
      run(() =>
        manage.importConnections(contextOf(context), {
          ...(input.machine === undefined ? {} : { machine: input.machine }),
          ...(input.projectPath === undefined
            ? {}
            : { projectPath: input.projectPath }),
          ...(input.from === undefined ? {} : { from: input.from }),
          ...(input.names === undefined ? {} : { names: input.names }),
          ...(input.home === undefined ? {} : { home: input.home }),
          ...(input.thisThreadOnly === true
            ? { threads: "thread" as const }
            : {}),
          reason: input.reason ?? null,
        }),
      ),
  });

  bb.agents.registerTool({
    name: "bb_mcp_update_connection",
    description:
      "Change one of bb's MCP connections. Switching it off for this thread (enabledForThread: false), switching it off for " +
      "this project, and switching tools off happen at once. Anything that gives more access (switching it on, turning a tool " +
      "back on, a new address, new keys, moving it to every project) is shown to the person as a card and happens only if they " +
      "approve; that result arrives later as a message.",
    parameters: z.strictObject({
      connection: z.string().describe("The connection's short name."),
      enabledForThread: z
        .boolean()
        .optional()
        .describe("On or off for this thread only."),
      enabledForProject: z
        .boolean()
        .optional()
        .describe("On or off for every thread in this project."),
      tools: z
        .strictObject({
          enable: z.array(z.string().min(1)).max(100).optional(),
          disable: z.array(z.string().min(1)).max(100).optional(),
        })
        .optional()
        .describe(
          "Tools to switch on or off, by the server's own name (without the connection prefix).",
        ),
      name: z.string().optional().describe("A new display name."),
      url: z.string().optional().describe("A new address."),
      command: commandSchema
        .optional()
        .describe(
          "A new command for a connection that runs one. The person approves exactly what will run; send it on its own, without other changes.",
        ),
      secrets: z
        .array(secretSpecSchema)
        .max(8)
        .optional()
        .describe(
          `New header values for the person to enter. ${SECRETS_DESCRIPTION}`,
        ),
      clientCredentials: clientCredentialsSchema,
      home: z
        .enum(["project", "global"])
        .optional()
        .describe(
          "project: only this thread's project. global: every project.",
        ),
      reason: reasonSchema.optional().describe(REASON_DESCRIPTION),
    }),
    presentation: {
      label: {
        pending: "Changing an MCP connection",
        completed: "Changed an MCP connection",
      },
    },
    execute: (input, context) =>
      run(() =>
        manage.update(contextOf(context), {
          connection: input.connection,
          reason: input.reason ?? null,
          ...(input.enabledForThread === undefined
            ? {}
            : {
                thread: {
                  threadId: context.threadId,
                  override: input.enabledForThread ? "on" : "off",
                },
              }),
          ...(input.enabledForProject === undefined
            ? {}
            : {
                project: {
                  projectId: context.projectId,
                  override: input.enabledForProject ? "on" : "off",
                },
              }),
          ...(input.tools?.enable === undefined
            ? {}
            : { toolsOn: input.tools.enable }),
          ...(input.tools?.disable === undefined
            ? {}
            : { toolsOff: input.tools.disable }),
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.url === undefined ? {} : { url: input.url }),
          ...(input.command === undefined
            ? {}
            : { command: toCommandRequest(input.command) }),
          ...(input.secrets === undefined ? {} : { secrets: input.secrets }),
          ...(input.clientCredentials === undefined
            ? {}
            : { clientCredentials: input.clientCredentials }),
          ...(input.home === undefined
            ? {}
            : {
                homeProjectId:
                  input.home === "global" ? null : context.projectId,
              }),
        }),
      ),
  });

  bb.agents.registerTool({
    name: "bb_mcp_sign_in",
    description:
      'Ask the person to sign in to an MCP connection that needs an OAuth sign-in (a call failed with "needs you to sign in"). ' +
      "bb shows them a sign-in card in this thread; the result (signed in, or declined) arrives later as a message.",
    parameters: z.strictObject({
      connection: z.string().describe("The connection's short name."),
      reason: reasonSchema.optional().describe(REASON_DESCRIPTION),
    }),
    presentation: {
      label: {
        pending: "Asking to sign in to an MCP connection",
        completed: "Asked to sign in to an MCP connection",
      },
    },
    execute: (input, context) =>
      run(() =>
        manage.signIn(contextOf(context), {
          connection: input.connection,
          reason: input.reason ?? null,
        }),
      ),
  });

  bb.agents.registerTool({
    name: "bb_mcp_remove_connection",
    description:
      "Ask the person to remove one of bb's MCP connections, with its stored keys and sign-in. bb shows them a card; nothing is " +
      "removed unless they approve, and the result arrives later as a message.",
    parameters: z.strictObject({
      connection: z.string().describe("The connection's short name."),
      reason: reasonSchema.describe(REASON_DESCRIPTION),
    }),
    presentation: {
      label: {
        pending: "Asking to remove an MCP connection",
        completed: "Asked to remove an MCP connection",
      },
    },
    execute: (input, context) =>
      run(() =>
        manage.remove(contextOf(context), {
          connection: input.connection,
          reason: input.reason,
        }),
      ),
  });
}
