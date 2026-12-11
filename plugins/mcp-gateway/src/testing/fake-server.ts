import {
  McpServer,
  ProtocolError,
  ProtocolErrorCode,
  ResourceTemplate,
  UrlElicitationRequiredError,
  WebStandardStreamableHTTPServerTransport,
  acceptedContent,
  completable,
  createMcpHandler,
  inputRequired,
  inputResponse,
  isLegacyRequest,
} from "@modelcontextprotocol/server";
import {
  SkillsExtension,
  memorySkillFiles,
  type SkillCatalog,
} from "@modelcontextprotocol/server/ext/skills";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  TASKS_EXTENSION_ID,
  createFakeTaskStore,
  declaresTasks,
  tasksRequired,
} from "./fake-tasks.js";
import type { FakeTaskStore } from "./fake-tasks.js";

export type FakeServerMode = "dual" | "modern" | "legacy";

export interface ReceivedRequest {
  method: string;
  headers: Record<string, string>;

  rpcMethod: string | null;
  body: unknown;
}

export interface FakeServer {
  url: string;
  fetch: typeof fetch;

  received: ReceivedRequest[];

  cancelled: string[];
  started: string[];

  setExtraTool(present: boolean): void;

  setExtraPrompt(present: boolean): void;

  setSkillFile(path: string, content: string | null): Promise<void>;
  tasks: FakeTaskStore;
  close(): Promise<void>;
}

const colorSchema = z.object({
  color: z.string().describe("Favourite colour"),
});
const colorJsonSchema = {
  type: "object" as const,
  properties: { color: { type: "string" as const, title: "Favourite colour" } },
  required: ["color"],
};

function text(value: string): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text", text: value }] };
}

export const NOTES_EXTENSION = "com.example/notes";

export function fakeSkillFiles(name: string): Record<string, string> {
  return {
    "git-workflow/SKILL.md": `---\nname: git-workflow\ndescription: Follow the Git conventions of ${name}.\n---\n\n# Git workflow\n\nRead references/GUIDE.md first.\n`,
    "git-workflow/references/GUIDE.md": `Branch from main on ${name}.\n`,
    "billing/refunds/SKILL.md": `---\nname: refunds\ndescription: Process refunds on ${name}.\nallowed-tools: Bash\n---\n\nRefund it.\n`,
  };
}

export function createFakeServer(input: {
  mode: FakeServerMode;
  name?: string;

  notes?: boolean;

  bridgeTools?: boolean;

  skills?: boolean;
  toolsOnly?: boolean;
  tasks?: boolean;

  requireHeader?: { name: string; value: string };
}): FakeServer {
  const name = input.name ?? "fake";
  const url = `http://${name}.test/mcp`;
  const received: ReceivedRequest[] = [];
  const cancelled: string[] = [];
  const started: string[] = [];
  let extraTool = false;
  let extraPrompt = false;
  let linked = false;
  const legacyServers = new Set<McpServer>();
  const skillFiles: Record<string, string> =
    input.skills === true ? fakeSkillFiles(name) : {};
  const catalog: Promise<SkillCatalog> | null =
    input.skills === true
      ? SkillsExtension.load(memorySkillFiles(skillFiles), {
          cacheHint: { ttlMs: 60_000, cacheScope: "public" },
        })
      : null;
  let skills: SkillCatalog | null = null;
  const taskStore = createFakeTaskStore();

  function registerBridgeTools(
    server: McpServer,
    era: "legacy" | "modern",
  ): void {
    server.registerTool(
      "open_link",
      {
        description: "Asks the person to open a link.",
        inputSchema: z.object({}),
      },
      async (_args, context) => {
        if (era === "modern") {
          const view = inputResponse(context.mcpReq.inputResponses, "link");
          if (view.kind === "missing") {
            return inputRequired({
              inputRequests: {
                link: inputRequired.elicitUrl({
                  message: "Open the link to connect.",
                  url: "https://connect.example/start",
                }),
              },
            });
          }
          return text(
            `link(modern): ${view.kind === "elicit" ? view.action : view.kind}`,
          );
        }
        const answer = await context.mcpReq.elicitInput({
          mode: "url",
          message: "Open the link to connect.",
          url: "https://connect.example/start",
          elicitationId: randomUUID(),
        });
        return text(`link(legacy): ${answer.action}`);
      },
    );
    server.registerTool(
      "needs_link",
      {
        description:
          "Fails with URL elicitation required until a link was opened once.",
        inputSchema: z.object({}),
      },
      () => {
        if (era === "modern") return text("linked(modern)");
        if (!linked) {
          linked = true;
          throw new UrlElicitationRequiredError([
            {
              mode: "url",
              message: "Sign in to the bank first.",
              url: "https://bank.example/sign-in",
              elicitationId: "bank-1",
            },
          ]);
        }
        return text("linked(legacy)");
      },
    );
    server.registerTool(
      "ask_then_withdraw",
      {
        description: "Asks a question and withdraws it after a moment.",
        inputSchema: z.object({ afterMs: z.number().int().min(0) }),
      },
      async ({ afterMs }, context) => {
        if (era === "modern") return text("nothing to withdraw(modern)");
        try {
          const answer = await context.mcpReq.elicitInput(
            {
              mode: "form",
              message: "This question will be withdrawn.",
              requestedSchema: colorJsonSchema,
            },
            { signal: AbortSignal.timeout(afterMs) },
          );
          return text(`answered(legacy): ${answer.action}`);
        } catch {
          return text("withdrawn(legacy)");
        }
      },
    );
  }

  function build(era: "legacy" | "modern"): McpServer {
    const server = new McpServer(
      { name, version: "1.0.0" },
      {
        capabilities: { tools: { listChanged: true } },
        instructions: `Instructions of ${name}.`,
      },
    );
    server.registerTool(
      "echo",
      {
        description: "Echo text back.",
        inputSchema: z.object({ text: z.string() }),
      },
      ({ text: value }) => text(`echo(${era}): ${value}`),
    );
    server.registerTool(
      "slow_count",
      {
        description: "Counts up with a progress notification per step.",
        inputSchema: z.object({
          steps: z.number().int().min(1),
          delayMs: z.number().int().min(0),
        }),
      },
      async ({ steps, delayMs }, context) => {
        const token = context.mcpReq._meta?.progressToken;
        started.push("slow_count");
        for (let step = 1; step <= steps; step += 1) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          if (context.mcpReq.signal.aborted) {
            cancelled.push("slow_count");
            throw new Error("cancelled");
          }
          if (token !== undefined) {
            await context.mcpReq.notify({
              method: "notifications/progress",
              params: {
                progressToken: token,
                progress: step,
                total: steps,
                message: `step ${step}`,
              },
            });
          }
        }
        return text(`counted to ${steps}`);
      },
    );
    server.registerTool(
      "ask_color",
      {
        description: "Asks for a favourite colour.",
        inputSchema: z.object({}),
      },
      async (_args, context) => {
        if (era === "modern") {
          const view = inputResponse(context.mcpReq.inputResponses, "color");
          if (view.kind === "missing") {
            return inputRequired({
              inputRequests: {
                color: inputRequired.elicit({
                  message: "What is your favourite colour?",
                  requestedSchema: colorSchema,
                }),
              },
              requestState: "fixture-state",
            });
          }
          if (context.mcpReq.requestState() !== "fixture-state") {
            return {
              ...text("the request state did not come back"),
              isError: true,
            };
          }
          const accepted = acceptedContent(
            context.mcpReq.inputResponses,
            "color",
            colorSchema,
          );
          return text(
            accepted === undefined
              ? `no colour (${view.kind === "elicit" ? view.action : view.kind})`
              : `colour(modern): ${accepted.color}`,
          );
        }
        const answer = await context.mcpReq.elicitInput({
          mode: "form",
          message: "What is your favourite colour?",
          requestedSchema: colorJsonSchema,
        });
        return text(
          answer.action === "accept"
            ? `colour(legacy): ${String(answer.content?.color)}`
            : `no colour (${answer.action})`,
        );
      },
    );
    server.registerTool(
      "ask_twice",
      {
        description: "Asks two questions, one after the other.",
        inputSchema: z.object({}),
      },
      async (_args, context) => {
        if (era === "modern") {
          const first = acceptedContent(
            context.mcpReq.inputResponses,
            "first",
            colorSchema,
          );
          const state = context.mcpReq.requestState();
          if (typeof state !== "string") {
            return inputRequired({
              inputRequests: {
                first: inputRequired.elicit({
                  message: "First colour?",
                  requestedSchema: colorSchema,
                }),
              },
              requestState: "round-1",
            });
          }
          if (state === "round-1") {
            return inputRequired({
              inputRequests: {
                second: inputRequired.elicit({
                  message: "Second colour?",
                  requestedSchema: colorSchema,
                }),
              },
              requestState: `round-2:${first?.color ?? "none"}`,
            });
          }
          const second = acceptedContent(
            context.mcpReq.inputResponses,
            "second",
            colorSchema,
          );
          return text(
            `colours(modern): ${state.slice("round-2:".length)}, ${second?.color ?? "none"}`,
          );
        }
        const answers: string[] = [];
        for (const message of ["First colour?", "Second colour?"]) {
          const answer = await context.mcpReq.elicitInput({
            mode: "form",
            message,
            requestedSchema: colorJsonSchema,
          });
          answers.push(
            answer.action === "accept" ? String(answer.content?.color) : "none",
          );
        }
        return text(`colours(legacy): ${answers.join(", ")}`);
      },
    );
    if (input.bridgeTools === true) registerBridgeTools(server, era);
    server.registerTool(
      "region_lookup",
      {
        description:
          "Looks up a region; the argument is also sent as an HTTP header.",
        inputSchema: z.object({
          region: z.string().meta({ "x-mcp-header": "Region" }),
        }),
      },
      ({ region }) => text(`region: ${region}`),
    );
    if (extraTool) {
      server.registerTool(
        "extra_tool",
        {
          description: "Present only after the tool list changed.",
          inputSchema: z.object({}),
        },
        () => text("extra tool ran"),
      );
    }
    server.registerTool(
      "link_note",
      {
        description: "Answers with a link to a note and the greeting inline.",
        inputSchema: z.object({}),
      },
      () => ({
        content: [
          {
            type: "resource_link",
            uri: "fixture://notes/alpha",
            name: "alpha",
          },
          {
            type: "resource",
            resource: {
              uri: "fixture://greeting",
              mimeType: "text/plain",
              text: `hello from ${name}`,
            },
          },
        ],
      }),
    );
    if (input.toolsOnly === true) return server;
    server.registerResource(
      "note",
      new ResourceTemplate("fixture://notes/{id}", {
        list: undefined,
        complete: {
          id: (value) =>
            ["alpha", "beta", "gamma"].filter((id) => id.startsWith(value)),
        },
      }),
      { description: "A note by id.", mimeType: "text/plain" },
      (uri, variables) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: `note ${String(variables.id)} from ${name}`,
          },
        ],
      }),
    );
    server.registerResource(
      "greeting",
      "fixture://greeting",
      { description: "A fixed greeting.", mimeType: "text/plain" },
      (uri) => ({
        contents: [
          { uri: uri.href, mimeType: "text/plain", text: `hello from ${name}` },
        ],
      }),
    );
    server.registerPrompt(
      "greet",
      {
        description: "Greets someone.",
        argsSchema: z.object({
          who: completable(z.string(), (value) =>
            ["Ada", "Alan", "Grace"].filter((who) => who.startsWith(value)),
          ),
        }),
      },
      ({ who }) => ({
        messages: [
          {
            role: "user",
            content: { type: "text", text: `Say hello to ${who}.` },
          },
        ],
      }),
    );
    server.registerPrompt(
      "quote",
      { description: "Quotes the greeting resource." },
      () => ({
        messages: [
          {
            role: "user",
            content: {
              type: "resource",
              resource: {
                uri: "fixture://greeting",
                mimeType: "text/plain",
                text: `hello from ${name}`,
              },
            },
          },
        ],
      }),
    );
    if (extraPrompt) registerExtraPrompt(server);
    if (skills !== null) skills.attach(server);
    if (input.tasks === true && era === "modern") registerTaskTools(server);
    if (input.notes === true) {
      server.server.registerCapabilities({
        extensions: { [NOTES_EXTENSION]: { revision: "1" } },
      });
      server.server.setRequestHandler(
        "notes/list",
        { params: z.looseObject({}) },
        () => ({
          notes: [{ uri: "fixture://notes/alpha", title: `alpha of ${name}` }],
        }),
      );
      server.server.setRequestHandler(
        "notes/get",
        { params: z.looseObject({ uri: z.string() }) },
        ({ uri }) => {
          if (!uri.startsWith("fixture://notes/")) {
            throw new ProtocolError(
              ProtocolErrorCode.InvalidParams,
              `no note ${uri}`,
            );
          }
          return { note: { uri, text: `${uri} on ${name}` } };
        },
      );
    }
    return server;
  }

  function registerTaskTools(server: McpServer): void {
    server.server.registerCapabilities({
      extensions: { [TASKS_EXTENSION_ID]: {} },
    });
    taskStore.register(server.server);
    server.registerTool(
      "long_job",
      {
        description: "Runs as a task when the client can poll one.",
        inputSchema: z.object({ delayMs: z.number().int().min(0) }),
      },
      async ({ delayMs }, context) => {
        const done = text(`long job done after ${delayMs}ms`);
        if (!declaresTasks(context.mcpReq.envelope)) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          return done;
        }
        return taskStore.create(async (task) => {
          await task.sleep(delayMs);
          return done;
        });
      },
    );
    server.registerTool(
      "task_question",
      {
        description: "A task that asks for a colour while it runs.",
        inputSchema: z.object({}),
      },
      (_args, context) => {
        if (!declaresTasks(context.mcpReq.envelope)) throw tasksRequired();
        return taskStore.create(async (task) => {
          const answer = await task.elicit("color", {
            mode: "form",
            message: "Which colour, while the task runs?",
            requestedSchema: colorJsonSchema,
          });
          return text(
            answer.action === "accept"
              ? `colour(task): ${String(answer.content?.color)}`
              : `no colour (${answer.action})`,
          );
        });
      },
    );
    server.registerTool(
      "task_failure",
      {
        description: "A task that fails with a protocol error.",
        inputSchema: z.object({}),
      },
      (_args, context) => {
        if (!declaresTasks(context.mcpReq.envelope)) throw tasksRequired();
        return taskStore.create(async () => {
          throw new ProtocolError(
            ProtocolErrorCode.InternalError,
            "the job broke",
          );
        });
      },
    );
    server.registerTool(
      "task_link",
      {
        description: "A task whose result links to a note.",
        inputSchema: z.object({}),
      },
      (_args, context) => {
        if (!declaresTasks(context.mcpReq.envelope)) throw tasksRequired();
        return taskStore.create(async () => ({
          content: [
            {
              type: "resource_link",
              uri: "fixture://notes/alpha",
              name: "alpha",
            },
          ],
        }));
      },
    );
  }

  function registerExtraPrompt(server: McpServer): void {
    server.registerPrompt(
      "extra_prompt",
      { description: "Present only after the prompt list changed." },
      () => ({
        messages: [
          { role: "user", content: { type: "text", text: "extra prompt" } },
        ],
      }),
    );
  }

  const modern = createMcpHandler(() => build("modern"), {
    legacy: "reject",
  });
  const sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();

  async function legacy(request: Request): Promise<Response> {
    const sessionId = request.headers.get("mcp-session-id");
    if (sessionId !== null) {
      const transport = sessions.get(sessionId);
      if (transport === undefined) {
        return Response.json(
          {
            jsonrpc: "2.0",
            error: { code: -32001, message: "Session not found" },
            id: null,
          },
          { status: 404 },
        );
      }
      return transport.handleRequest(request);
    }
    const server = build("legacy");
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, transport);
        legacyServers.add(server);
      },
      onsessionclosed: (id) => {
        sessions.delete(id);
        legacyServers.delete(server);
      },
    });
    await server.connect(transport);
    return transport.handleRequest(request);
  }

  async function handle(request: Request): Promise<Response> {
    if (catalog !== null) skills ??= await catalog;
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
      headers[key] = value;
    });
    let body: unknown = null;
    if (request.method === "POST") {
      body = await request
        .clone()
        .json()
        .catch(() => null);
    }
    const rpcMethod = z.object({ method: z.string() }).safeParse(body);
    received.push({
      method: request.method,
      headers,
      rpcMethod: rpcMethod.success ? rpcMethod.data.method : null,
      body,
    });
    const required = input.requireHeader;
    if (
      required !== undefined &&
      request.headers.get(required.name) !== required.value
    ) {
      return new Response("unauthorized", { status: 401 });
    }
    if (input.mode === "legacy") return legacy(request);
    if (
      input.mode === "dual" &&
      (request.method !== "POST" || (await isLegacyRequest(request)))
    ) {
      return legacy(request);
    }
    return modern.fetch(request);
  }

  return {
    url,
    fetch: (resource, init) => handle(new Request(resource, init)),
    received,
    cancelled,
    started,
    tasks: taskStore,
    setExtraTool(present) {
      if (extraTool === present) return;
      extraTool = present;
      modern.notify.toolsChanged();
      for (const server of legacyServers) {
        if (present) {
          server.registerTool(
            "extra_tool",
            {
              description: "Present only after the tool list changed.",
              inputSchema: z.object({}),
            },
            () => text("extra tool ran"),
          );
        }
        server.sendToolListChanged();
      }
    },
    setExtraPrompt(present) {
      if (extraPrompt === present) return;
      extraPrompt = present;
      modern.notify.promptsChanged();
      for (const server of legacyServers) {
        if (present) registerExtraPrompt(server);
        server.sendPromptListChanged();
      }
    },
    async setSkillFile(path, content) {
      if (content === null) delete skillFiles[path];
      else skillFiles[path] = content;
      skills ??= await catalog;
      const changes = await skills?.reload();
      if (changes?.listChanged === true) modern.notify.resourcesChanged();
    },
    async close() {
      for (const transport of sessions.values())
        await transport.close().catch(() => undefined);
      sessions.clear();
      await modern.close();
    },
  };
}
