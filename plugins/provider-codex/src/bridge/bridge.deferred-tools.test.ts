import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
import { handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

afterEach(() => vi.unstubAllEnvs());

const inputSchema = { type: "object", properties: {} };
const flatTools = [
  { type: "function", name: "plugin_tap", description: "Tap", inputSchema },
];

type LoggedRequest = { method: string; params: unknown };

function readLoggedRequests(requestLogPath: string): LoggedRequest[] {
  return readFileSync(requestLogPath, "utf8")
    .trim()
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as LoggedRequest);
}

function warningDeltas(
  messages: ReadonlyArray<{ method?: string; params?: unknown }>,
) {
  return messages
    .filter((message) => message.method === "thread/delta")
    .flatMap(
      (message) =>
        (
          message.params as {
            deltas?: Array<{ kind: string; summary?: string }>;
          }
        )?.deltas ?? [],
    )
    .filter((delta) => delta.kind === "provider.warning");
}

async function withDeferredBridge<T>(
  config: Record<string, unknown>,
  run: (ctx: {
    workspace: string;
    requestLogPath: string;
    responseLogPath: string;
    bridge: ReturnType<typeof createBridgeJsonRpcTestHarness>;
  }) => Promise<T>,
): Promise<T> {
  const workspace = mkdtempSync(join(tmpdir(), "bb-codex-defer-"));
  const scriptPath = join(workspace, "script.json");
  const requestLogPath = join(workspace, "requests.jsonl");
  const responseLogPath = join(workspace, "responses.jsonl");
  writeFileSync(
    scriptPath,
    JSON.stringify({ requestLogPath, responseLogPath, ...config }),
  );
  stubFakeCodexAppServer(scriptPath);
  const bridge = createBridgeJsonRpcTestHarness(handleLine);
  try {
    return await run({ workspace, requestLogPath, responseLogPath, bridge });
  } finally {
    bridge.sendRequest(999, "thread/stop", {
      threadId: "thr_deferred",
      providerThreadId: "codex-thread",
      intent: "release",
      activeTurnId: null,
    });
    await bridge.waitForResponse(999).catch(() => undefined);
    bridge.restore();
    rmSync(workspace, { recursive: true, force: true });
  }
}

it("starts Codex 0.170 with deferred plugin tools and routes their namespaced calls by bare name", async () => {
  const threadId = "thr_deferred";
  await withDeferredBridge(
    {
      initializeResult: { userAgent: "codex_cli_rs/0.170.0" },
      modelList: {
        data: [
          { id: "catalog-model", model: "catalog-model", isDefault: true },
        ],
      },
      turns: [
        [
          {
            method: "turn/started",
            params: {
              threadId: "codex-thread",
              turn: { id: "turn-1", status: "inProgress" },
            },
          },
          {
            kind: "request",
            method: "item/tool/call",
            params: {
              threadId: "codex-thread",
              turnId: "turn-1",
              callId: "call-1",
              namespace: "bb_plugins",
              tool: "plugin_tap",
              arguments: { x: 1, y: 2 },
            },
          },
          {
            method: "turn/completed",
            params: {
              threadId: "codex-thread",
              turn: { id: "turn-1", status: "completed" },
            },
          },
        ],
      ],
    },
    async ({ workspace, requestLogPath, responseLogPath, bridge }) => {
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: workspace,
        instructionMode: "append",
        options: { ...FULL_ACCESS_SESSION_OPTIONS, model: "catalog-model" },
        dynamicTools: [
          {
            name: "update_environment_directory",
            description: "Directory",
            inputSchema,
            alwaysListed: true,
          },
          { name: "plugin_tap", description: "Tap", inputSchema },
        ],
      });
      const start = await bridge.waitForResponse(1);
      const providerThreadId = (start.result as { providerThreadId: string })
        .providerThreadId;
      const threadStart = readLoggedRequests(requestLogPath).find(
        (request) => request.method === "thread/start",
      );
      expect(threadStart?.params).toMatchObject({
        dynamicTools: [
          { type: "function", name: "update_environment_directory" },
          {
            type: "namespace",
            name: "bb_plugins",
            tools: [
              { type: "function", name: "plugin_tap", deferLoading: true },
            ],
          },
        ],
      });

      bridge.sendRequest(2, "turn/start", {
        threadId,
        providerThreadId,
        input: [{ type: "text", text: "Tap", mentions: [] }],
        clientRequestId: "creq_d3f3rr3d2z",
        options: FULL_ACCESS_SESSION_OPTIONS,
      });
      await vi.waitFor(() => {
        expect(
          bridge.messages.some(
            (message) => message.method === "item/tool/call",
          ),
        ).toBe(true);
      });
      const call = bridge.messages.find(
        (message) => message.method === "item/tool/call",
      );
      expect(call?.params).toMatchObject({
        threadId,
        callId: "call-1",
        tool: "plugin_tap",
        arguments: { x: 1, y: 2 },
      });
      handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: call?.id,
          result: {
            contentItems: [{ type: "inputText", text: "tapped" }],
            success: true,
          },
        }),
      );
      await bridge.waitForResponse(2);
      await vi.waitFor(() => {
        expect(readFileSync(responseLogPath, "utf8").trim()).not.toBe("");
      });
      expect(
        JSON.parse(readFileSync(responseLogPath, "utf8").trim()),
      ).toMatchObject({
        result: {
          contentItems: [{ type: "inputText", text: "tapped" }],
          success: true,
        },
      });
    },
  );
}, 30_000);

it.each([
  [
    "Codex older than 0.170.0",
    {
      userAgent: "codex_cli_rs/0.169.0",
      model: "catalog-model",
      catalog: ["catalog-model"],
    },
  ],
  [
    "a 0.170.0 prerelease",
    {
      userAgent: "codex_cli_rs/0.170.0-alpha.1",
      model: "catalog-model",
      catalog: ["catalog-model"],
    },
  ],
  [
    "an unreported Codex version",
    { model: "catalog-model", catalog: ["catalog-model"] },
  ],
  [
    "a model outside Codex's catalog",
    {
      userAgent: "codex_cli_rs/0.170.0",
      model: "custom-model",
      catalog: ["catalog-model"],
    },
  ],
  [
    "a non-catalog config.toml default model when no model is selected",
    {
      userAgent: "codex_cli_rs/0.170.0",
      configRead: { config: { model: "custom-config-model" } },
      catalog: ["catalog-model"],
    },
  ],
  [
    "a slow model/list exceeding the deferral wait budget",
    {
      userAgent: "codex_cli_rs/0.170.0",
      model: "catalog-model",
      catalog: ["catalog-model"],
      modelListDelayMs: 250,
      waitMs: "30",
    },
  ],
])(
  "sends the flat tool list for %s",
  async (_name, args) => {
    if ("waitMs" in args && args.waitMs !== undefined) {
      vi.stubEnv("BB_CODEX_DEFERRED_TOOLS_CATALOG_WAIT_MS", args.waitMs);
    }
    await withDeferredBridge(
      {
        initializeResult:
          "userAgent" in args && args.userAgent
            ? { userAgent: args.userAgent }
            : {},
        ...("configRead" in args && args.configRead
          ? { configRead: args.configRead }
          : {}),
        modelListDelayMs:
          "modelListDelayMs" in args ? (args.modelListDelayMs ?? 0) : 0,
        modelList: {
          data: args.catalog.map((model, index) => ({
            id: model,
            model,
            isDefault: index === 0,
          })),
        },
        turns: [],
      },
      async ({ workspace, requestLogPath, bridge }) => {
        bridge.sendRequest(1, "thread/start", {
          threadId: "thr_deferred",
          cwd: workspace,
          instructionMode: "append",
          options: {
            ...FULL_ACCESS_SESSION_OPTIONS,
            ...("model" in args && args.model ? { model: args.model } : {}),
          },
          dynamicTools: [
            { name: "plugin_tap", description: "Tap", inputSchema },
          ],
        });
        await bridge.waitForResponse(1);
        const requests = readLoggedRequests(requestLogPath);
        const threadStart = requests.find(
          (entry) => entry.method === "thread/start",
        );
        expect(
          (threadStart?.params as { dynamicTools?: unknown }).dynamicTools,
        ).toEqual(flatTools);
        expect(
          requests.filter((entry) => entry.method === "model/list").length,
        ).toBeLessThanOrEqual(1);
      },
    );
  },
  30_000,
);

it("loads the model catalog once per session and defers for the catalog default model", async () => {
  await withDeferredBridge(
    {
      initializeResult: { userAgent: "codex_cli_rs/0.170.0" },
      modelList: {
        data: [
          { id: "catalog-model", model: "catalog-model", isDefault: true },
        ],
      },
      turns: [],
    },
    async ({ workspace, requestLogPath, bridge }) => {
      bridge.sendRequest(1, "thread/start", {
        threadId: "thr_deferred",
        cwd: workspace,
        instructionMode: "append",
        options: FULL_ACCESS_SESSION_OPTIONS,
        dynamicTools: [{ name: "plugin_tap", description: "Tap", inputSchema }],
      });
      expect((await bridge.waitForResponse(1)).error).toBeUndefined();
      const threadStart = readLoggedRequests(requestLogPath).find(
        (request) => request.method === "thread/start",
      );
      expect(threadStart?.params).toMatchObject({
        dynamicTools: [
          {
            type: "namespace",
            name: "bb_plugins",
            tools: [
              { type: "function", name: "plugin_tap", deferLoading: true },
            ],
          },
        ],
      });
      await vi.waitFor(() => {
        expect(bridge.messages).toContainEqual(
          expect.objectContaining({
            method: "thread/delta",
            params: expect.objectContaining({
              deltas: expect.arrayContaining([
                expect.objectContaining({
                  kind: "extension.state",
                  extensionKind: "bb/provider-model-catalog",
                }),
              ]),
            }),
          }),
        );
      });
      expect(
        readLoggedRequests(requestLogPath).filter(
          (request) => request.method === "model/list",
        ),
      ).toHaveLength(1);
    },
  );
}, 30_000);

it("preserves context and warns once when a deferred thread switches to a model outside the catalog", async () => {
  const threadId = "thr_deferred";
  await withDeferredBridge(
    {
      initializeResult: { userAgent: "codex_cli_rs/0.170.0" },
      modelList: {
        data: [
          { id: "catalog-model", model: "catalog-model", isDefault: true },
          { id: "catalog-model-2", model: "catalog-model-2" },
        ],
      },
    },
    async ({ workspace, requestLogPath, bridge }) => {
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: workspace,
        instructionMode: "append",
        options: { ...FULL_ACCESS_SESSION_OPTIONS, model: "catalog-model" },
        dynamicTools: [{ name: "plugin_tap", description: "Tap", inputSchema }],
      });
      const start = await bridge.waitForResponse(1);
      const providerThreadId = (start.result as { providerThreadId: string })
        .providerThreadId;

      const sendTurn = async (id: number, model: string, compact = false) => {
        bridge.sendRequest(id, "turn/start", {
          threadId,
          providerThreadId,
          input: compact
            ? [
                {
                  type: "text",
                  text: "/compact",
                  mentions: [
                    {
                      start: 0,
                      end: "/compact".length,
                      resource: {
                        kind: "command",
                        trigger: "/",
                        name: "compact",
                        source: "command",
                        origin: "builtin",
                        label: "compact",
                        argumentHint: null,
                      },
                    },
                  ],
                },
              ]
            : [{ type: "text", text: "Tap", mentions: [] }],
          clientRequestId: `creq_d3f3rwrn2${id}`,
          options: { ...FULL_ACCESS_SESSION_OPTIONS, model },
        });
        expect((await bridge.waitForResponse(id)).error).toBeUndefined();
      };

      await sendTurn(2, "catalog-model-2");
      await sendTurn(3, "custom-model", true);
      expect(warningDeltas(bridge.messages)).toHaveLength(0);

      await sendTurn(4, "custom-model");
      await vi.waitFor(() => {
        expect(warningDeltas(bridge.messages)).toHaveLength(1);
      });
      expect(warningDeltas(bridge.messages)[0]?.summary).toContain(
        "custom-model",
      );

      await sendTurn(5, "custom-model");
      expect(warningDeltas(bridge.messages)).toHaveLength(1);

      await sendTurn(6, "catalog-model");
      await sendTurn(7, "custom-model");
      await vi.waitFor(() => {
        expect(warningDeltas(bridge.messages)).toHaveLength(2);
      });
      expect(
        bridge.messages.filter(
          (message) => message.method === "session/replaced",
        ),
      ).toHaveLength(0);
      const requests = readLoggedRequests(requestLogPath);
      expect(
        requests.filter((request) => request.method === "thread/start"),
      ).toHaveLength(1);
      expect(
        requests.filter((request) => request.method === "model/list"),
      ).toHaveLength(1);
    },
  );
}, 30_000);
