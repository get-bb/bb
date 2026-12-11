import {
  McpServer,
  ProtocolError,
  ProtocolErrorCode,
  acceptedContent,
  createMcpHandler,
  inputRequired,
  inputResponse,
} from "@modelcontextprotocol/server";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  TASKS_EXTENSION_ID,
  createFakeTaskStore,
  declaresTasks,
} from "./fake-tasks.js";

const REQUIRES_TASKS = new Set(["failing_job"]);

const nameSchema = z.object({ name: z.string() });
const confirmJsonSchema = {
  type: "object" as const,
  properties: { confirm: { type: "boolean" as const, title: "Delete it?" } },
  required: ["confirm"],
};
const nameJsonSchema = {
  type: "object" as const,
  properties: { name: { type: "string" as const, title: "Name" } },
  required: ["name"],
};

function text(value: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text: value }], isError };
}

const requestSchema = z.looseObject({
  method: z.string(),
  id: z.union([z.string(), z.number()]).optional(),
  params: z
    .looseObject({ name: z.string().optional(), _meta: z.unknown() })
    .optional(),
});

export interface TasksFixture {
  fetch(request: Request): Promise<Response>;
  close(): Promise<void>;
}

export function createTasksFixture(): TasksFixture {
  const store = createFakeTaskStore({ pollIntervalMs: 100, ttlMs: 300_000 });

  function build(): McpServer {
    const server = new McpServer(
      { name: "tasks-fixture", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    server.server.registerCapabilities({
      extensions: { [TASKS_EXTENSION_ID]: {} },
    });
    store.register(server.server);
    server.registerTool(
      "greet",
      { description: "Greets someone.", inputSchema: nameSchema },
      ({ name }) => text("Hello, " + name + "!"),
    );
    server.registerTool(
      "slow_compute",
      {
        description: "Sleeps for a number of seconds.",
        inputSchema: z.object({
          seconds: z.number().min(0),
          label: z.string().optional(),
        }),
      },
      async ({ seconds, label }, context) => {
        const done = text(
          "computed " + (label ?? "") + " after " + seconds + "s",
        );
        if (!declaresTasks(context.mcpReq.envelope)) {
          await new Promise((resolve) => setTimeout(resolve, seconds * 1_000));
          return done;
        }
        return store.create(async (task) => {
          await task.sleep(seconds * 1_000);
          return done;
        });
      },
    );
    server.registerTool(
      "failing_job",
      {
        description: "A task that reports a tool error.",
        inputSchema: z.object({}),
      },
      () => store.create(async () => text("the job failed", true)),
    );
    server.registerTool(
      "protocol_error_job",
      {
        description: "A task that fails with a protocol error.",
        inputSchema: z.object({}),
      },
      () =>
        store.create(async () => {
          throw new ProtocolError(
            ProtocolErrorCode.InternalError,
            "protocol_error_job failed",
          );
        }),
    );
    server.registerTool(
      "confirm_delete",
      {
        description: "Asks before deleting a file.",
        inputSchema: z.object({ filename: z.string() }),
      },
      ({ filename }) =>
        store.create(async (task) => {
          const answer = await task.elicit("confirm", {
            mode: "form",
            message: "Delete " + filename + "?",
            requestedSchema: confirmJsonSchema,
          });
          return text(
            answer.action === "accept"
              ? "deleted " + filename
              : "kept " + filename + " (" + answer.action + ")",
          );
        }),
    );
    server.registerTool(
      "multi_input",
      {
        description: "Asks two questions at once.",
        inputSchema: z.object({}),
      },
      () =>
        store.create(async (task) => {
          const [first, second] = await Promise.all(
            ["first", "second"].map((key) =>
              task.elicit(key, {
                mode: "form",
                message: "Your " + key + " name?",
                requestedSchema: nameJsonSchema,
              }),
            ),
          );
          return text(
            "names: " +
              String(first?.content?.name) +
              ", " +
              String(second?.content?.name),
          );
        }),
    );
    server.registerTool(
      "test_tool_with_task",
      {
        description: "Asks for a name, then finishes as a task.",
        inputSchema: z.object({}),
      },
      (_args, context) => {
        const view = inputResponse(context.mcpReq.inputResponses, "name");
        if (view.kind === "missing") {
          return inputRequired({
            inputRequests: {
              name: inputRequired.elicit({
                message: "Your name?",
                requestedSchema: nameSchema,
              }),
            },
            requestState: "asked-name",
          });
        }
        const name =
          acceptedContent(context.mcpReq.inputResponses, "name", nameSchema)
            ?.name ?? "nobody";
        return store.create(async () => text("Hello, " + name + "!"));
      },
    );
    return server;
  }

  const handler = createMcpHandler(build, { legacy: "reject" });

  return {
    async fetch(request) {
      if (request.method === "POST") {
        const parsed = requestSchema.safeParse(
          await request
            .clone()
            .json()
            .catch(() => null),
        );
        const name = parsed.success ? parsed.data.params?.name : undefined;
        if (
          parsed.success &&
          parsed.data.method === "tools/call" &&
          name !== undefined &&
          REQUIRES_TASKS.has(name) &&
          !declaresTasks(parsed.data.params?._meta)
        ) {
          return Response.json(
            {
              jsonrpc: "2.0",
              id: parsed.data.id ?? null,
              error: {
                code: ProtocolErrorCode.MissingRequiredClientCapability,
                message: "Missing required client capability",
                data: {
                  requiredCapabilities: {
                    extensions: { [TASKS_EXTENSION_ID]: {} },
                  },
                },
              },
            },
            { status: 400 },
          );
        }
      }
      return handler.fetch(request);
    },
    close: () => handler.close(),
  };
}
