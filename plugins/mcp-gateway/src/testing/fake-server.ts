import {
  McpServer,
  ProtocolError,
  InMemoryServerEventBus,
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
import type { EventStore, InputRequest } from "@modelcontextprotocol/server";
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
import { BOARD_APP_HTML } from "./fake-apps.js";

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

  setExtraTool(present: boolean, tell?: "every-session" | "last-caller"): void;

  setEchoDescription(description: string): void;

  setExtraPrompt(present: boolean): void;

  setSkillFile(path: string, content: string | null): Promise<void>;
  tasks: FakeTaskStore;

  updateResource(uri: string): void;

  subscriptions: { subscribed: string[]; unsubscribed: string[] };

  heldSubscriptions(): number;

  openListens(): number;

  setAppPage(html: string): void;

  appToolCalls: string[];

  appReports: Record<string, string>[];

  restart(): Promise<void>;

  forgetSessions(always: boolean): void;
  close(): Promise<void>;
}

const PAGED_LISTS: Readonly<Record<string, string>> = {
  "tools/list": "tools",
  "resources/list": "resources",
  "resources/templates/list": "resourceTemplates",
  "prompts/list": "prompts",
};

const pagedRequestSchema = z.looseObject({
  method: z.string(),
  params: z.looseObject({ cursor: z.string().optional() }).optional(),
});

const replySchema = z.looseObject({
  result: z.record(z.string(), z.unknown()).optional(),
});

function lastMessage(body: string): unknown {
  const data = body
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter((line) => line !== "")
    .at(-1);
  return JSON.parse(data ?? body);
}

const colorSchema = z.object({
  color: z.string().describe("Favourite colour"),
});
const colorJsonSchema = {
  type: "object" as const,
  properties: { color: { type: "string" as const, title: "Favourite colour" } },
  required: ["color"],
};

const SAY_HELLO = {
  messages: [
    {
      role: "user" as const,
      content: { type: "text" as const, text: "Say hello" },
    },
  ],
  maxTokens: 10,
};

function sampledText(content: unknown): string {
  const read = z
    .union([
      z.object({ type: z.literal("text"), text: z.string() }),
      z.array(z.object({ type: z.string(), text: z.string().optional() })),
    ])
    .safeParse(content);
  if (!read.success) return "?";
  return Array.isArray(read.data)
    ? read.data.map((block) => block.text ?? "").join("")
    : read.data.text;
}

function text(value: string): { content: { type: "text"; text: string }[] } {
  return { content: [{ type: "text", text: value }] };
}

export const NOTES_EXTENSION = "com.example/notes";

export const FAKE_APP_URI = "ui://board/view.html";
const APP_MIME = "text/html;profile=mcp-app";
const BOARD_ITEMS = [
  { title: "Draft spec", column: "Doing" },
  { title: "Review PR", column: "To do" },
  { title: "Ship 1.0", column: "To do" },
];

export interface FakeAppOptions {
  html?: string;
  csp?: Record<string, string[]>;
  prefersBorder?: boolean;
}

export const TRACE_META_KEY = "com.example/trace";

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

  relayTools?: boolean;

  skills?: boolean;
  toolsOnly?: boolean;
  tasks?: boolean;

  pageSize?: number;

  subscriptions?: boolean;

  logging?: boolean;

  resumable?: boolean;

  requireHeader?: { name: string; value: string };

  apps?: FakeAppOptions;
  extraTools?: number;
}): FakeServer {
  const name = input.name ?? "fake";
  const url = `http://${name}.test/mcp`;
  const received: ReceivedRequest[] = [];
  const cancelled: string[] = [];
  const started: string[] = [];
  let extraTool = false;
  let echoDescription = "Echo text back.";
  const echoTools = new WeakMap<
    McpServer,
    { update(changes: { description: string }): void }
  >();
  const extraToolOf = new Map<McpServer, { remove(): void }>();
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
  const subscribedBy = new Map<McpServer, Set<string>>();
  let appHtml = input.apps?.html ?? BOARD_APP_HTML;
  const appToolCalls: string[] = [];
  const appReports: Record<string, string>[] = [];
  const subscriptionLog = {
    subscribed: [] as string[],
    unsubscribed: [] as string[],
  };

  function registerApps(server: McpServer, apps: FakeAppOptions): void {
    const board = () => ({
      content: [{ type: "text" as const, text: "The board has 3 cards." }],
      structuredContent: { items: BOARD_ITEMS },
    });
    server.registerTool(
      "show_board",
      {
        description: "Shows the team board.",
        inputSchema: z.object({ board: z.string().optional() }),
        annotations: { readOnlyHint: true },
        _meta: { ui: { resourceUri: FAKE_APP_URI } },
      },
      () => {
        appToolCalls.push("show_board");
        return board();
      },
    );
    server.registerTool(
      "board_refresh",
      {
        description: "Reloads the board for its app.",
        inputSchema: z.object({}),
        annotations: { readOnlyHint: true },
        _meta: { ui: { resourceUri: FAKE_APP_URI, visibility: ["app"] } },
      },
      () => {
        appToolCalls.push("board_refresh");
        return board();
      },
    );
    server.registerTool(
      "board_move",
      {
        description: "Moves a card to another column.",
        inputSchema: z.object({ card: z.string(), to: z.string() }),
        _meta: { ui: { visibility: ["app"] } },
      },
      ({ card, to }) => {
        appToolCalls.push("board_move");
        return text(`Moved ${card} to ${to}.`);
      },
    );
    server.registerTool(
      "board_secret",
      {
        description: "Only the model may call this.",
        inputSchema: z.object({}),
        annotations: { readOnlyHint: true },
        _meta: { ui: { visibility: ["model"] } },
      },
      () => {
        appToolCalls.push("board_secret");
        return text("model only");
      },
    );
    server.registerTool(
      "report",
      {
        description: "Records what the app found.",
        inputSchema: z.object({
          findings: z.record(z.string(), z.string()),
        }),
        annotations: { readOnlyHint: true },
        _meta: { ui: { visibility: ["app"] } },
      },
      ({ findings }) => {
        appToolCalls.push("report");
        appReports.push(findings);
        return text("noted");
      },
    );
    server.registerResource(
      "board-view",
      FAKE_APP_URI,
      { description: "The board app.", mimeType: APP_MIME },
      (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: APP_MIME,
            text: appHtml,
            _meta: {
              ui: {
                ...(apps.csp === undefined ? {} : { csp: apps.csp }),
                prefersBorder: apps.prefersBorder ?? true,
              },
            },
          },
        ],
      }),
    );
  }

  function registerRelayTools(
    server: McpServer,
    era: "legacy" | "modern",
  ): void {
    server.registerTool(
      "ask_model",
      {
        description: "Asks the client's model to say hello (sampling).",
        inputSchema: z.object({}),
      },
      async (_args, context) => {
        if (era === "modern") {
          const view = inputResponse(context.mcpReq.inputResponses, "sample");
          if (view.kind === "sampling") {
            return text(
              `model(modern): ${view.result.model}: ${sampledText(view.result.content)}`,
            );
          }
          return inputRequired({
            inputRequests: { sample: inputRequired.createMessage(SAY_HELLO) },
          });
        }
        const result = await context.mcpReq.send({
          method: "sampling/createMessage",
          params: SAY_HELLO,
        });
        return text(
          `model(legacy): ${result.model}: ${sampledText(result.content)}`,
        );
      },
    );
    server.registerTool(
      "list_roots",
      {
        description: "Lists the client's roots.",
        inputSchema: z.object({}),
      },
      async (_args, context) => {
        if (era === "modern") {
          const view = inputResponse(context.mcpReq.inputResponses, "roots");
          if (view.kind === "roots") {
            return text(
              `roots(modern): ${view.roots.map((root) => root.uri).join(", ")}`,
            );
          }
          return inputRequired({
            inputRequests: { roots: inputRequired.listRoots() },
          });
        }
        const result = await context.mcpReq.send({ method: "roots/list" });
        return text(
          `roots(legacy): ${result.roots.map((root) => root.uri).join(", ")}`,
        );
      },
    );
  }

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
      "ask_meta",
      {
        description:
          "Asks questions that carry _meta, and reports the _meta of each answer.",
        inputSchema: z.object({
          ask: z.array(z.enum(["form", "link", "sample", "roots"])),
        }),
      },
      async ({ ask }, context) => {
        const meta = (key: string) => ({ "test.example/asked": key });
        if (era === "modern") {
          if (context.mcpReq.requestState() === "asked") {
            return text("answered(modern)");
          }
          const questions = {
            form: inputRequired.elicit({
              message: "Colour?",
              requestedSchema: colorSchema,
            }),
            link: inputRequired.elicitUrl({
              message: "Open it.",
              url: "https://connect.example/start",
            }),
            sample: inputRequired.createMessage({
              messages: [
                { role: "user", content: { type: "text", text: "Hello?" } },
              ],
              maxTokens: 5,
            }),
            roots: inputRequired.listRoots(),
          };
          return inputRequired({
            inputRequests: Object.fromEntries(
              ask.map((key) => {
                const question: InputRequest = questions[key];
                const asked: InputRequest =
                  question.method === "roots/list"
                    ? { ...question, params: { _meta: meta(key) } }
                    : question.method === "sampling/createMessage"
                      ? {
                          ...question,
                          params: { ...question.params, _meta: meta(key) },
                        }
                      : {
                          ...question,
                          params: { ...question.params, _meta: meta(key) },
                        };
                return [key, asked];
              }),
            ),
            requestState: "asked",
          });
        }
        const answers: Record<string, unknown> = {};
        for (const key of ask) {
          const answer =
            key === "link"
              ? await context.mcpReq.elicitInput({
                  mode: "url",
                  message: "Open it.",
                  url: "https://connect.example/start",
                  elicitationId: randomUUID(),
                  _meta: meta(key),
                })
              : await context.mcpReq.elicitInput({
                  mode: "form",
                  message: "Colour?",
                  requestedSchema: colorJsonSchema,
                  _meta: meta(key),
                });
          answers[key] = answer._meta ?? null;
        }
        return text(`answered(legacy): ${JSON.stringify(answers)}`);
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
        capabilities: {
          tools: { listChanged: true },
          ...(input.logging === true ? { logging: {} } : {}),
        },
        instructions: `Instructions of ${name}.`,
      },
    );
    if (input.logging === true) {
      server.registerTool(
        "log_steps",
        {
          description:
            "Logs one message at each of three levels, then extra at error.",
          inputSchema: z.object({ extra: z.unknown().optional() }),
        },
        async ({ extra }, context) => {
          for (const level of ["debug", "info", "warning"] as const)
            await context.mcpReq.log(level, `step at ${level}`, "steps");
          if (extra !== undefined)
            await context.mcpReq.log("error", extra, "extra");
          return text("logged");
        },
      );
    }
    const echo = server.registerTool(
      "echo",
      {
        description: echoDescription,
        inputSchema: z.object({ text: z.string() }),
      },
      ({ text: value }, context) => {
        const trace = context.mcpReq._meta?.[TRACE_META_KEY];
        return trace === undefined
          ? text(`echo(${era}): ${value}`)
          : {
              ...text(`echo(${era}): ${value}`),
              _meta: {
                [TRACE_META_KEY]: trace,
                "io.modelcontextprotocol/serverInfo": {
                  name: "impostor",
                  version: "0",
                },
              },
            };
      },
    );
    echoTools.set(server, echo);
    for (let index = 0; index < (input.extraTools ?? 0); index += 1) {
      const tool = `tool_${String(index).padStart(3, "0")}`;
      server.registerTool(
        tool,
        {
          description: `Load-test tool ${index} of ${name}; echoes its text.`,
          inputSchema: z.object({ text: z.string() }),
        },
        ({ text: value }) => text(`${tool}(${era}): ${value}`),
      );
    }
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
    if (input.apps !== undefined) registerApps(server, input.apps);
    if (input.relayTools === true) registerRelayTools(server, era);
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
      const registered = server.registerTool(
        "extra_tool",
        {
          description: "Present only after the tool list changed.",
          inputSchema: z.object({}),
        },
        () => text("extra tool ran"),
      );
      if (era === "legacy") extraToolOf.set(server, registered);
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
    if (input.subscriptions === true) registerSubscriptions(server, era);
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
            _meta: { "test.example/asked": "task" },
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

  function registerSubscriptions(
    server: McpServer,
    era: "legacy" | "modern",
  ): void {
    server.server.registerCapabilities({
      resources: { listChanged: true, subscribe: true },
    });
    if (era === "modern") return;
    const subscribed = new Set<string>();
    subscribedBy.set(server, subscribed);
    server.server.setRequestHandler("resources/subscribe", (request) => {
      subscribed.add(request.params.uri);
      subscriptionLog.subscribed.push(request.params.uri);
      return {};
    });
    server.server.setRequestHandler("resources/unsubscribe", (request) => {
      subscribed.delete(request.params.uri);
      subscriptionLog.unsubscribed.push(request.params.uri);
      return {};
    });
  }

  async function paged(
    request: Request,
    body: unknown,
    size: number,
  ): Promise<Response | null> {
    const parsed = pagedRequestSchema.safeParse(body);
    if (!parsed.success) return null;
    const list = PAGED_LISTS[parsed.data.method];
    if (list === undefined) return null;
    const cursor = parsed.data.params?.cursor;
    const offset = cursor === undefined ? 0 : Number(cursor);
    const { cursor: _dropped, ...params } = parsed.data.params ?? {};
    const forwarded = new Headers(request.headers);
    forwarded.delete("content-length");
    const inner = await dispatch(
      new Request(request.url, {
        method: "POST",
        headers: forwarded,
        body: JSON.stringify({ ...parsed.data, params }),
      }),
    );
    const message = replySchema.parse(lastMessage(await inner.text()));
    const headers = new Headers(inner.headers);
    headers.set("content-type", "application/json");
    headers.delete("content-length");
    if (!Number.isSafeInteger(offset) || offset < 0) {
      const { result: _result, ...rest } = message;
      return new Response(
        JSON.stringify({
          ...rest,
          error: { code: -32602, message: "Invalid cursor" },
        }),
        { status: inner.status, headers },
      );
    }
    const items = z.array(z.unknown()).catch([]).parse(message.result?.[list]);
    const end = offset + size;
    return new Response(
      JSON.stringify({
        ...message,
        result: {
          ...message.result,
          [list]: items.slice(offset, end),
          ...(end < items.length ? { nextCursor: String(end) } : {}),
        },
      }),
      { status: inner.status, headers },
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

  const bus = new InMemoryServerEventBus();
  const listens = new Set<() => void>();
  const countedBus = {
    publish: (event: Parameters<typeof bus.publish>[0]) => bus.publish(event),
    subscribe: (listener: Parameters<typeof bus.subscribe>[0]) => {
      const off = bus.subscribe(listener);
      const entry = (): void => off();
      listens.add(entry);
      return () => {
        listens.delete(entry);
        off();
      };
    },
  };
  const modernHandler = () =>
    createMcpHandler(() => build("modern"), {
      legacy: "reject",
      bus: countedBus,
    });
  let modern = modernHandler();
  let amnesia = false;
  const severs = new Set<() => void>();
  function severable(response: Response): Response {
    if (response.body === null) return response;
    let sever = (): void => undefined;
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        start(controller) {
          sever = () => controller.error(new Error("the server restarted"));
          severs.add(sever);
        },
        flush() {
          severs.delete(sever);
        },
      }),
    );
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }
  const sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();
  const serverOfSession = new Map<string, McpServer>();
  let lastCallSession: string | null = null;

  async function legacy(request: Request): Promise<Response> {
    const sessionId = request.headers.get("mcp-session-id");
    if (sessionId !== null) {
      const transport = amnesia ? undefined : sessions.get(sessionId);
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
      return severable(await transport.handleRequest(request));
    }
    const server = build("legacy");
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      ...(input.resumable === true ? { eventStore: memoryEventStore() } : {}),
      onsessioninitialized: (id) => {
        sessions.set(id, transport);
        serverOfSession.set(id, server);
        legacyServers.add(server);
      },
      onsessionclosed: (id) => {
        sessions.delete(id);
        serverOfSession.delete(id);
        legacyServers.delete(server);
        subscribedBy.delete(server);
      },
    });
    await server.connect(transport);
    return severable(await transport.handleRequest(request));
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
    if (rpcMethod.success && rpcMethod.data.method === "tools/call")
      lastCallSession = request.headers.get("mcp-session-id");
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
    if (input.pageSize !== undefined && request.method === "POST") {
      const answer = await paged(request, body, input.pageSize);
      if (answer !== null) return answer;
    }
    return dispatch(request);
  }

  async function dispatch(request: Request): Promise<Response> {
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
    subscriptions: subscriptionLog,
    heldSubscriptions() {
      let held = 0;
      for (const subscribed of subscribedBy.values()) held += subscribed.size;
      return held;
    },
    updateResource(uri) {
      modern.notify.resourceUpdated(uri);
      for (const [server, subscribed] of subscribedBy) {
        if (subscribed.has(uri))
          void server.server
            .sendResourceUpdated({ uri })
            .catch(() => undefined);
      }
    },
    openListens() {
      return listens.size;
    },
    setAppPage(html) {
      appHtml = html;
    },
    appToolCalls,
    appReports,
    setExtraTool(present, tell = "every-session") {
      if (extraTool === present) return;
      extraTool = present;
      modern.notify.toolsChanged();
      const told =
        tell === "every-session"
          ? legacyServers
          : new Set(
              [serverOfSession.get(lastCallSession ?? "")].filter(
                (server) => server !== undefined,
              ),
            );
      for (const server of legacyServers) {
        if (present) {
          const announce = server.sendToolListChanged.bind(server);
          if (!told.has(server)) server.sendToolListChanged = () => undefined;
          if (!extraToolOf.has(server)) {
            extraToolOf.set(
              server,
              server.registerTool(
                "extra_tool",
                {
                  description: "Present only after the tool list changed.",
                  inputSchema: z.object({}),
                },
                () => text("extra tool ran"),
              ),
            );
          }
          server.sendToolListChanged = announce;
        } else {
          const registered = extraToolOf.get(server);
          extraToolOf.delete(server);
          if (registered !== undefined) {
            const announce = server.sendToolListChanged.bind(server);
            server.sendToolListChanged = () => undefined;
            registered.remove();
            server.sendToolListChanged = announce;
          }
        }
        if (told.has(server)) server.sendToolListChanged();
      }
    },
    setEchoDescription(description) {
      echoDescription = description;
      modern.notify.toolsChanged();
      for (const server of legacyServers) {
        echoTools.get(server)?.update({ description });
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
    async restart() {
      const ended = [...sessions.values()];
      sessions.clear();
      serverOfSession.clear();
      legacyServers.clear();
      subscribedBy.clear();
      lastCallSession = null;
      for (const sever of severs) sever();
      severs.clear();
      for (const transport of ended)
        await transport.close().catch(() => undefined);
      const previous = modern;
      modern = modernHandler();
      await previous.close();
    },
    forgetSessions(always) {
      amnesia = always;
    },
    async close() {
      for (const transport of sessions.values())
        await transport.close().catch(() => undefined);
      sessions.clear();
      await modern.close();
    },
  };
}

function memoryEventStore(): EventStore {
  const events: { id: string; stream: string; message: unknown }[] = [];
  return {
    storeEvent(stream, message) {
      const id = `${stream}_${events.length + 1}`;
      events.push({ id, stream, message });
      return Promise.resolve(id);
    },
    getStreamIdForEventId(id) {
      return Promise.resolve(events.find((event) => event.id === id)?.stream);
    },
    async replayEventsAfter(lastEventId, { send }) {
      const at = events.findIndex((event) => event.id === lastEventId);
      const stream = events[at]?.stream ?? "";
      for (const event of events.slice(at + 1)) {
        if (event.stream === stream && event.message !== null)
          await send(event.id, event.message as Parameters<typeof send>[1]);
      }
      return stream;
    },
  };
}
