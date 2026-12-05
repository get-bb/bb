/**
 * The box's own MCP server in every thread (docs/installing-apps.md, step 2, piece 9): the three
 * tools of `<box>/mcp` (`list_apis`, `describe_api`, `call_operation`) offered to the agent as
 * `box_list_apis`, `box_describe_api` and `box_call_operation`, with the server's own
 * descriptions and its instructions as a section of the prompt. Owned by the bb box plugin
 * (box.ts), not a connector: no person adds, signs in to or removes it, and Settings does not
 * list it.
 *
 * Reached from Agents' backend on the platform's loopback address (`BB_PLATFORM_URL + "/mcp"`),
 * which the platform gives and nobody types, so not through the connectors' guarded fetch. Every
 * request carries `Authorization: Bearer <the thread's token>`, the token box.ts asks for and
 * renews for the thread's person: asked for each request, so a renewed token is the one the next
 * request sends. A request refused as `401` (an ended token) forgets that token and is sent once
 * more with a new one (pi-mcp's `AuthProvider.onUnauthorized`). The token stays in this process:
 * it is in no tool's arguments, no result and nothing the model is shown, so every thread has
 * the tools, whatever computer it works on, a thread with no computer included.
 *
 * What is asked when:
 *
 * - once per process, by the first thread that has a message, with its token: the server's
 *   instructions and its tools (`initialize`, `tools/list`). They are the same for every caller
 *   and never change while the platform runs, and the platform restarts Agents when it restarts;
 * - once per thread, at its first call: a client (`initialize`, kept for the thread's life);
 * - each call: `tools/call`, one request, with the token as it is then.
 */
import {
  McpClient,
  McpHttpError,
  StreamableHttpTransport,
  type Tool as McpTool,
  toLlmContent,
} from "@earendil-works/pi-mcp";
import {
  section,
  type ToolRegistration,
  Type,
} from "@bb-box/agents-plugin/agent";
import { MAX_RESULT_CHARS } from "@bb-box/agents-builtin-plugins/connectors/contract.ts";

/** What each of the server's tools is called in a thread: read as the box's, and kept apart. */
export const BOX_TOOLS = {
  list_apis: "box_list_apis",
  describe_api: "box_describe_api",
  call_operation: "box_call_operation",
} as const;
type ServerTool = keyof typeof BOX_TOOLS;

const SERVER_NAMES = /\b(list_apis|describe_api|call_operation)\b/g;

/**
 * The server's words with its tools' names as the thread has them. Nothing else is changed: they
 * were written for a model that has never heard of bb box.
 */
export const asNamedHere = (text: string) =>
  text.replace(SERVER_NAMES, (name) => BOX_TOOLS[name as ServerTool]);

/** The prompt section the server's instructions are in. */
export const BOX_SECTION = "bb-box";

/** How long asking for the definitions or opening a client may take. */
const ASK_MS = 10_000;
/** How long a call may take: past the platform's own 60 s for an operation, as app-kit waits. */
const CALL_MS = 70_000;

/** The thread's token for the box, as box.ts holds it. */
export type BoxAuth = {
  /** The token to send now: the one held, or a new one asked for. */
  token(): Promise<string>;
  /** The platform said this token has ended: forget it, so that the next request asks anew. */
  ended(token: string): void;
};

type Definitions = { instructions: string; tools: McpTool[] };
/**
 * The server's instructions and tools, once a thread has had them. Until then each thread that
 * needs them asks with its own token: one person's token that cannot be had says nothing of
 * another's.
 */
let definitions: Definitions | undefined;

/** The app's name of each API seen in a listing or a description: what the timeline names. */
const appNames = new Map<string, string>();

const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** A refusal's sentence from the body the platform answered, or the error's own words. */
function said(error: unknown): string {
  if (error instanceof McpHttpError) {
    try {
      const body = JSON.parse(error.body) as { error?: { message?: string } };
      if (typeof body.error?.message === "string")
        return `${error.status === 401 ? "Unauthenticated: " : ""}${body.error.message}`;
    } catch {
      // Not the platform's JSON: its status says what there is.
    }
  }
  return reason(error);
}

async function open(url: string, auth: BoxAuth): Promise<McpClient> {
  const client = new McpClient({
    name: "agents",
    version: "1",
    requestTimeoutMs: ASK_MS,
  });
  await client.connect(
    new StreamableHttpTransport({
      url,
      // Stateless: nothing is held open between requests.
      openGetStream: false,
      authProvider: {
        token: () => auth.token(),
        async onUnauthorized({ token }) {
          if (token !== undefined) auth.ended(token);
        },
      },
    }),
  );
  return client;
}

/** Remembers the app's name of each API an answer names. */
function learn(value: unknown) {
  if (value === null || typeof value !== "object") return;
  const answer = value as {
    apis?: { name?: unknown; appName?: unknown }[];
    name?: unknown;
    api?: unknown;
    appName?: unknown;
  };
  const one = (api: unknown, app: unknown) => {
    if (typeof api === "string" && typeof app === "string")
      appNames.set(api, app);
  };
  if (Array.isArray(answer.apis))
    for (const api of answer.apis) one(api.name, api.appName);
  one(answer.api ?? answer.name, answer.appName);
}

/** What one call may put into a thread's context, as for a connector's tool. */
function capped(content: { type: string; text?: string }[]) {
  let left = MAX_RESULT_CHARS;
  const kept: typeof content = [];
  for (const block of content) {
    const text = block.text ?? "";
    if (block.type !== "text" || text.length <= left) {
      kept.push(block);
      left -= text.length;
      continue;
    }
    kept.push({ type: "text", text: text.slice(0, Math.max(0, left)) });
    kept.push({
      type: "text",
      text: `[The result was longer than ${MAX_RESULT_CHARS} characters and was cut.]`,
    });
    break;
  }
  return kept;
}

/**
 * The tools and the section for one thread. `offer(extension)` is the plugin's
 * `bb.agent.extend`; `ready()` brings the thread's tools in once the definitions are known, and is
 * awaited before each message goes in, so the first turn already has them.
 */
export function boxConnection(options: {
  url: string;
  auth: BoxAuth;
  offer(extension: {
    sections: ReturnType<typeof section>[];
    tools: ToolRegistration[];
  }): void;
  warn(message: string, fields: Record<string, unknown>): void;
}) {
  const { url, auth } = options;
  let client: Promise<McpClient> | undefined;
  const clientNow = () => {
    if (client === undefined) {
      const opening = open(url, auth);
      client = opening;
      opening.then(
        (opened) =>
          opened.onClose(() => {
            if (client === opening) client = undefined;
          }),
        () => {
          if (client === opening) client = undefined;
        },
      );
    }
    return client;
  };

  const call = async (
    name: ServerTool,
    args: Record<string, unknown>,
    signal: AbortSignal | undefined,
  ) => {
    let result;
    try {
      result = await (
        await clientNow()
      ).callTool(name, args, {
        timeoutMs: CALL_MS,
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      signal?.throwIfAborted();
      return {
        isError: true,
        output: [
          {
            type: "text" as const,
            text: `This bb box could not be reached: ${said(error)}`,
          },
        ],
      };
    }
    if (result.isError !== true) learn(result.structuredContent);
    const api = typeof args.api === "string" ? args.api : undefined;
    const app = api === undefined ? undefined : appNames.get(api);
    return {
      // A refusal is the platform's: its name and its sentence, as they are.
      output: capped(toLlmContent(result)) as { type: "text"; text: string }[],
      isError: result.isError === true,
      ...(app === undefined ? {} : { details: { app } }),
    };
  };

  const toolOf = (tool: McpTool): ToolRegistration => {
    const name = tool.name as ServerTool;
    return {
      name: BOX_TOOLS[name],
      description: asNamedHere(tool.description ?? tool.title ?? tool.name),
      // Providers need an object schema, and some reject one without `properties`.
      parameters: Type.Unsafe({
        ...tool.inputSchema,
        type: "object",
        properties: (tool.inputSchema.properties as object | undefined) ?? {},
      }),
      // Reading again after a restart changes nothing; a call might, so it is not run twice.
      ...(tool.annotations?.readOnlyHint === true
        ? { replay: "safe" as const }
        : {}),
      execute: async (args, _api, context) =>
        call(
          name,
          (args ?? {}) as Record<string, unknown>,
          context.abortSignal,
        ),
    };
  };

  const about = section(BOX_SECTION, () =>
    definitions === undefined ? "" : asNamedHere(definitions.instructions),
  );

  let offered = false;
  const offer = (known: Definitions) => {
    if (offered) return;
    offered = true;
    options.offer({
      sections: [about],
      tools: known.tools
        .filter((tool) => Object.hasOwn(BOX_TOOLS, tool.name))
        .map(toolOf),
    });
  };
  if (definitions !== undefined) offer(definitions);

  return {
    /** Brings the tools in, asking for the definitions first if no thread has yet. */
    async ready() {
      if (offered) return;
      if (definitions === undefined) {
        try {
          const opened = await clientNow();
          const tools = await opened.listTools({ timeoutMs: ASK_MS });
          definitions ??= { instructions: opened.instructions ?? "", tools };
        } catch (error) {
          // Tried again at the next message; the thread goes on without them meanwhile.
          options.warn("This bb box's tools could not be had", {
            reason: said(error),
          });
          return;
        }
      }
      offer(definitions);
    },
    /** Closes the thread's client, when the thread is unloaded. */
    async close() {
      const closing = client;
      client = undefined;
      await closing?.then((opened) => opened.close()).catch(() => undefined);
    },
  };
}
