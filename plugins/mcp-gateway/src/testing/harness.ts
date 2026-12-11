import { createMemoryLegacySessionStore } from "../engine/legacy-sessions.js";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type {
  CreateMessageRequest,
  CreateMessageResult,
  ElicitRequest,
  ElicitResult,
  Root,
} from "@modelcontextprotocol/client";
import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { createGateway } from "../engine/gateway.js";
import type { Gateway, GatewayOptions, View } from "../engine/gateway.js";
import type { UpstreamTarget } from "../engine/upstream.js";
import { createSecretBox } from "../secrets.js";
import { MIGRATIONS } from "../connections.js";
import type { Principal } from "../tokens.js";
import { TOOL_REVIEW_MIGRATIONS, createToolReview } from "../tool-review.js";
import type { HeldKind, ToolReview } from "../tool-review.js";
import { createFakeServer } from "./fake-server.js";
import type {
  FakeAppOptions,
  FakeServer,
  FakeServerMode,
} from "./fake-server.js";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

export interface TestRig {
  gateway: Gateway;
  servers: Record<string, FakeServer>;
  events: { event: string; detail?: Record<string, unknown> }[];
  review: ToolReview | null;
  heldCalls: { threadId: string | null; tool: string; kind: HeldKind }[];

  connect(input: {
    era: "modern" | "legacy";
    view: View;
    principal?: Principal;

    answer?: (
      params: ElicitRequest["params"],
    ) => ElicitResult | Promise<ElicitResult>;
    onToolsChanged?: () => void;
    onPromptsChanged?: () => void;
    onResourcesChanged?: () => void;
    extensions?: Record<string, Record<string, string>>;
    urlElicitation?: boolean;

    sampling?: (
      params: CreateMessageRequest["params"],
    ) => CreateMessageResult | Promise<CreateMessageResult>;
    roots?: Root[];
  }): Promise<Client>;
  restart(): void;
  legacySessions: ReturnType<typeof createMemoryLegacySessionStore>;
  add(slug: string, mode: FakeServerMode): void;
  close(): Promise<void>;
}

export const ANONYMOUS: Principal = {
  tokenId: "token-anonymous",
  threadId: null,
  projectId: null,
  hostId: null,
};

function rpcMethodOf(body: unknown): string | null {
  if (typeof body !== "string") return null;
  try {
    const parsed = z.object({ method: z.string() }).safeParse(JSON.parse(body));
    return parsed.success ? parsed.data.method : null;
  } catch {
    return null;
  }
}

function heldAnswer(
  answer: Promise<Response>,
  until: Promise<void>,
  signal: AbortSignal | undefined,
  stats: { open: number; aborted: number } | undefined,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    if (stats !== undefined) stats.open += 1;
    const close = (): void => {
      if (stats !== undefined) stats.open -= 1;
    };
    const abort = (): void => {
      close();
      if (stats !== undefined) stats.aborted += 1;
      reject(
        signal?.reason ??
          new DOMException("The request was aborted", "AbortError"),
      );
    };
    if (signal?.aborted === true) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    void Promise.all([answer, until]).then(
      ([response]) => {
        if (signal?.aborted === true) return;
        signal?.removeEventListener("abort", abort);
        close();
        resolve(response);
      },
      (error: unknown) => {
        if (signal?.aborted === true) return;
        signal?.removeEventListener("abort", abort);
        close();
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

export function createTestRig(input: {
  servers: Record<string, FakeServerMode>;
  gateway?: Partial<
    Pick<
      GatewayOptions,
      | "approveCall"
      | "askUser"
      | "callTimeoutMs"
      | "clientExtensions"
      | "earlyHeadAfterMs"
      | "extensions"
      | "now"
      | "onCatalogChanged"
      | "parkTtlMs"
      | "taskHoldMs"
      | "lateAnswerMs"
      | "toolsPageSize"
      | "listPageSize"
      | "onToolCall"
      | "onServerLog"
      | "sessionIdleMs"
      | "exposure"
    >
  >;

  notes?: string[];

  skills?: string[];
  toolsOnly?: string[];
  tasks?: string[];
  subscriptions?: string[];
  resumable?: string[];
  logging?: string[];
  pageSize?: Record<string, number>;

  bridgeTools?: boolean;

  relayTools?: boolean;

  review?: boolean;

  headers?: Record<string, Record<string, string>>;
  requireHeader?: Record<string, { name: string; value: string }>;

  standaloneStreamDelayMs?: number;

  apps?: Record<string, FakeAppOptions>;
  holdAnswers?: {
    method: string;
    until: Promise<void>;
    stats?: { open: number; aborted: number };
  };

  extraTools?: Record<string, number>;
}): TestRig {
  const servers: Record<string, FakeServer> = {};
  const targets: UpstreamTarget[] = [];
  const add = (slug: string, mode: FakeServerMode): void => {
    const required = input.requireHeader?.[slug];
    const server = createFakeServer({
      mode,
      name: slug,
      notes: input.notes?.includes(slug) === true,
      skills: input.skills?.includes(slug) === true,
      toolsOnly: input.toolsOnly?.includes(slug) === true,
      tasks: input.tasks?.includes(slug) === true,
      bridgeTools: input.bridgeTools === true,
      relayTools: input.relayTools === true,
      subscriptions: input.subscriptions?.includes(slug) === true,
      logging: input.logging?.includes(slug) === true,
      resumable: input.resumable?.includes(slug) === true,
      ...(input.pageSize?.[slug] === undefined
        ? {}
        : { pageSize: input.pageSize[slug] }),
      ...(required === undefined ? {} : { requireHeader: required }),
      ...(input.apps?.[slug] === undefined ? {} : { apps: input.apps[slug] }),
      ...(input.extraTools?.[slug] === undefined
        ? {}
        : { extraTools: input.extraTools[slug] }),
    });
    servers[slug] = server;
    targets.push({
      id: `mcpc_${slug}`,
      slug,
      name: `${slug} server`,
      url: server.url,
      headers: input.headers?.[slug] ?? {},
      era: "auto",
    });
  };
  for (const [slug, mode] of Object.entries(input.servers)) add(slug, mode);
  const route: typeof fetch = (resource, init) => {
    const request = new Request(resource, init);
    const server = Object.values(servers).find(
      (candidate) => candidate.url === request.url,
    );
    if (server === undefined)
      return Promise.reject(new Error(`no fake server at ${request.url}`));
    const held = input.holdAnswers;
    if (
      held !== undefined &&
      request.method === "POST" &&
      rpcMethodOf(init?.body) === held.method
    ) {
      return heldAnswer(
        server.fetch(resource, init),
        held.until,
        init?.signal ?? undefined,
        held.stats,
      );
    }
    const delayMs =
      request.method === "GET" ? (input.standaloneStreamDelayMs ?? 0) : 0;
    if (delayMs === 0) return server.fetch(resource, init);
    return new Promise((resolve) => {
      setTimeout(() => resolve(server.fetch(resource, init)), delayMs);
    });
  };
  const events: TestRig["events"] = [];
  const heldCalls: TestRig["heldCalls"] = [];
  const log = (event: string, detail?: Record<string, unknown>): void => {
    events.push(detail === undefined ? { event } : { event, detail });
  };
  const review =
    input.review === true
      ? (() => {
          const db = new Database(":memory:");
          for (const statement of [...MIGRATIONS, ...TOOL_REVIEW_MIGRATIONS])
            db.exec(statement);
          return createToolReview({ db, log });
        })()
      : null;
  const box = createSecretBox(randomBytes(32));
  const legacySessions = createMemoryLegacySessionStore();
  const start = (): Gateway =>
    createGateway({
      legacySessions,
      connections: () => targets,
      box,
      version: "0.0.0-test",
      log,
      ...(review === null
        ? {}
        : {
            reviewTools: (target, tools, complete) =>
              review.observe(target, tools, complete),
            mayCallUnlisted: (target, tool) =>
              review.mayCallUnlisted(target.id, tool),
            onHeldCall: ({ threadId, tool, kind }) => {
              heldCalls.push({ threadId, tool, kind });
            },
          }),
      fetch: route,
      resolve: async () => ["127.0.0.1"],
      ...input.gateway,
    });
  let gateway = start();
  const clients: Client[] = [];
  return {
    get gateway() {
      return gateway;
    },
    servers,
    events,
    review,
    heldCalls,
    legacySessions,
    async connect({
      era,
      view,
      principal = ANONYMOUS,
      answer,
      onToolsChanged,
      onPromptsChanged,
      onResourcesChanged,
      extensions,
      urlElicitation,
      sampling,
      roots,
    }) {
      const client = new Client(
        { name: `test-${era}-client`, version: "1.0.0" },
        {
          capabilities: {
            ...(answer === undefined
              ? {}
              : {
                  elicitation: {
                    form: {},
                    ...(urlElicitation === true ? { url: {} } : {}),
                  },
                }),
            ...(extensions === undefined ? {} : { extensions }),
            ...(sampling === undefined ? {} : { sampling: {} }),
            ...(roots === undefined ? {} : { roots: {} }),
          },
          versionNegotiation: {
            mode: era === "modern" ? { pin: "2026-07-28" } : "legacy",
          },
          listChanged: {
            ...(onToolsChanged === undefined
              ? {}
              : { tools: { onChanged: onToolsChanged } }),
            ...(onPromptsChanged === undefined
              ? {}
              : { prompts: { onChanged: onPromptsChanged } }),
            ...(onResourcesChanged === undefined
              ? {}
              : { resources: { onChanged: onResourcesChanged } }),
          },
        },
      );
      if (answer !== undefined) {
        client.setRequestHandler("elicitation/create", (request) =>
          answer(request.params),
        );
      }
      if (sampling !== undefined) {
        client.setRequestHandler("sampling/createMessage", (request) =>
          sampling(request.params),
        );
      }
      if (roots !== undefined) {
        client.setRequestHandler("roots/list", () => ({ roots }));
      }
      await client.connect(
        new StreamableHTTPClientTransport(new URL("http://gateway.test/mcp"), {
          fetch: (resource, init) => {
            const request = new Request(resource, init);
            init?.signal?.addEventListener(
              "abort",
              () => request.signal.reason as unknown,
              { once: true },
            );
            return gateway.handle(request, view, principal);
          },
        }),
      );
      clients.push(client);
      return client;
    },
    add(slug, mode) {
      add(slug, mode);
      gateway.catalogChanged();
    },
    restart() {
      void gateway.close();
      gateway = start();
    },
    async close() {
      for (const client of clients) await client.close().catch(() => undefined);
      await gateway.close();
      for (const server of Object.values(servers)) await server.close();
    },
  };
}

export function firstText(result: {
  content: { type: string; text?: string }[];
}): string {
  const block = result.content[0];
  return block !== undefined &&
    block.type === "text" &&
    block.text !== undefined
    ? block.text
    : JSON.stringify(result.content);
}

const rpcReplySchema = z.looseObject({
  result: z.looseObject({}).optional(),
  error: z.looseObject({ code: z.number(), message: z.string() }).optional(),
});

export async function modernRequest(
  gateway: Gateway,
  input: {
    view: View;
    principal: Principal;
    method: string;
    params: Record<string, unknown>;
    elicitation?: boolean | "url";
    extensions?: Record<string, Record<string, unknown>>;
    logLevel?: string;
    capabilities?: Record<string, unknown>;
    headers?: Record<string, string>;
  },
): Promise<
  z.infer<typeof rpcReplySchema> & { status: number; messages: unknown[] }
> {
  const named = input.params.name ?? input.params.taskId ?? input.params.uri;
  const name: Record<string, string> =
    typeof named === "string" ? { "mcp-name": named } : {};
  const capabilities = {
    ...(input.elicitation === false
      ? {}
      : input.elicitation === "url"
        ? { elicitation: { form: {}, url: {} } }
        : { elicitation: { form: {} } }),
    ...(input.extensions === undefined ? {} : { extensions: input.extensions }),
    ...input.capabilities,
  };
  const response = await gateway.handle(
    new Request("http://gateway.test/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": input.method,
        ...name,
        ...input.headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: input.method,
        params: {
          ...input.params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": {
              name: "raw",
              version: "1.0.0",
            },
            "io.modelcontextprotocol/clientCapabilities": capabilities,
            ...(input.logLevel === undefined
              ? {}
              : { "io.modelcontextprotocol/logLevel": input.logLevel }),
          },
        },
      }),
    }),
    input.view,
    input.principal,
  );
  const body = await response.text();
  const lines = body
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter((line) => line !== "");
  const data = lines.at(-1);
  return {
    ...rpcReplySchema.parse(JSON.parse(data ?? body)),
    status: response.status,
    messages: lines.slice(0, -1).map((line): unknown => JSON.parse(line)),
  };
}

export async function collectGarbage(): Promise<void> {
  setFlagsFromString("--expose-gc");
  const gc = z.function().parse(runInNewContext("gc"));
  for (let round = 0; round < 3; round += 1) {
    gc();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
