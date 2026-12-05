import { BodyTooLarge, readLimited } from "@bb-box/agents-protocol";
import { type Op, OpError } from "@bb-box/agents-plugin";
import { CORS } from "./oauth.ts";
import {
  ArgumentError,
  runTool,
  type ToolContext,
  toolError,
  toolsFor,
} from "./tools.ts";

/**
 * Agents' MCP server: the Model Context Protocol's Streamable HTTP transport at `/mcp`,
 * without sessions. Each POST is one JSON-RPC message (or a batch, for clients of the 2025-03-26
 * revision) answered with JSON; nothing is pushed, so there is no stream to GET. Who is asking
 * is the bearer token alone, checked on every request.
 */

const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST = VERSIONS[0]!;
const MAX_BODY_BYTES = 1024 * 1024;

const INSTRUCTIONS = `Agents runs coding agents in threads, each with its own machines, tools and memory.
Use start_thread to hand a task to a new Agents agent (write the message so it stands on its own), send_message to talk to one, and wait_for_thread or read_thread to see what it did. When a thread waits on a person, read_thread shows the request and answer_request answers it.
The workspace's memory (notes and places), skills, schedules and history are the same ones Agents' own agents use.`;

type Message = {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
};

/** What the server needs of the deployment for one request. */
export type McpDeps = {
  /** The deployment's operations, by name. */
  ops(): Promise<ReadonlyMap<string, Op>>;
  /** Call an operation as the signed-in agent: the same checks as an API token's call. */
  call(
    name: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown>;
  /** What the sign-in allows: `read-only` or a permission mode. */
  access: string;
  /** The server's version, as it introduces itself. */
  version: string;
};

const reply = (id: unknown, result: unknown) => ({
  jsonrpc: "2.0",
  id,
  result,
});
const failure = (id: unknown, code: number, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

const respond = (body: unknown, status = 200) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      ...(body === null ? {} : { "content-type": "application/json" }),
      "cache-control": "no-store",
      ...CORS,
    },
  });

/** What an operation's refusal says to the agent. */
function errorText(error: unknown): string {
  if (error instanceof ArgumentError) return error.message;
  if (error instanceof OpError) {
    const hint = error.hint ? ` ${error.hint}` : "";
    return `${error.message}${hint}`;
  }
  return error instanceof Error ? error.message : String(error);
}

async function handle(
  message: Message,
  deps: McpDeps,
  signal: AbortSignal,
): Promise<unknown> {
  const { id, method } = message;
  const isRequest = id !== undefined && id !== null;
  if (message.jsonrpc !== "2.0" || typeof method !== "string") {
    return failure(id, -32600, "Not a JSON-RPC 2.0 request");
  }
  // A notification (initialized, cancelled) or a client's answer is taken, and needs none.
  if (!isRequest) return undefined;
  const params = (
    typeof message.params === "object" && message.params !== null
      ? message.params
      : {}
  ) as Record<string, unknown>;
  switch (method) {
    case "initialize": {
      const asked =
        typeof params.protocolVersion === "string"
          ? params.protocolVersion
          : LATEST;
      return reply(id, {
        protocolVersion: VERSIONS.includes(asked) ? asked : LATEST,
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: "agents",
          title: "Agents",
          version: deps.version,
        },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return reply(id, {});
    case "tools/list": {
      const tools = toolsFor(await deps.ops(), deps.access).map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: { title: tool.title, ...tool.annotations },
      }));
      return reply(id, { tools });
    }
    case "tools/call": {
      const name = params.name;
      const ops = await deps.ops();
      const tool = toolsFor(ops, deps.access).find((one) => one.name === name);
      if (tool === undefined)
        return failure(id, -32602, `There is no tool ${String(name)}`);
      const context: ToolContext = {
        call: deps.call,
        access: deps.access,
        ops,
        signal,
      };
      try {
        return reply(id, await runTool(tool, params.arguments, context));
      } catch (error) {
        return reply(id, toolError(errorText(error)));
      }
    }
    case "resources/list":
      return reply(id, { resources: [] });
    case "resources/templates/list":
      return reply(id, { resourceTemplates: [] });
    case "prompts/list":
      return reply(id, { prompts: [] });
    default:
      return failure(id, -32601, `There is no method ${method}`);
  }
}

/** Answer one request to `/mcp`, from an agent whose sign-in was checked. */
export async function serveMcp(
  request: Request,
  deps: McpDeps,
): Promise<Response> {
  if (request.method === "OPTIONS")
    return new Response(null, { status: 204, headers: CORS });
  // Nothing is ever pushed, and there is no session to end.
  if (request.method !== "POST") {
    return new Response(null, {
      status: 405,
      headers: { allow: "POST, OPTIONS", ...CORS },
    });
  }
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES)
    return respond(failure(null, -32600, "That request is too large"), 413);
  let body: unknown;
  try {
    let raw: Uint8Array;
    try {
      // Counted as it arrives, so a body without a length is not held past the limit.
      raw = await readLimited(request.body, MAX_BODY_BYTES);
    } catch (error) {
      if (error instanceof BodyTooLarge)
        return respond(failure(null, -32600, "That request is too large"), 413);
      throw error;
    }
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return respond(failure(null, -32700, "The body is not JSON"), 400);
  }
  if (Array.isArray(body)) {
    const answers = (
      await Promise.all(
        body.map((one) => handle(one as Message, deps, request.signal)),
      )
    ).filter((answer) => answer !== undefined);
    return answers.length === 0 ? respond(null, 202) : respond(answers);
  }
  if (typeof body !== "object" || body === null) {
    return respond(failure(null, -32600, "Not a JSON-RPC 2.0 request"), 400);
  }
  const answer = await handle(body as Message, deps, request.signal);
  return answer === undefined ? respond(null, 202) : respond(answer);
}
