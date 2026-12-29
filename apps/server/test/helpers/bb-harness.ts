import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setExperiments } from "@bb/db";
import { CORE_PLUGIN_DIRECTORIES } from "@bb/domain";
import { serve } from "@hono/node-server";
import { beforeAll } from "vitest";
import { registerHostRpcResponder } from "./host-rpc.js";
import { seedHostSession } from "./seed.js";
import { storedRows, type StoredRow } from "./server-placed.js";
import type { TestAppHarness } from "./test-app.js";

export const BB_HARNESS_PLUGIN_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../plugins/bb-harness",
);
export const BB_HARNESS_PLUGIN_ID = "bb--harness";
export const BB_HARNESS_PROVIDER_ID = "bb-harness";

process.env.BB_HARNESS_ECHO = "1";

const OWN_NAPS = String(process.pid).padStart(7, "0");

export function nap(seconds: string): string {
  return `${seconds}${OWN_NAPS}`;
}

function napPattern(seconds: string): string {
  return `sleep ${seconds}${OWN_NAPS}([^0-9]|$)`;
}

export function sleeping(seconds: string): boolean {
  return (
    spawnSync("pgrep", ["-f", napPattern(seconds.replaceAll(".", "\\."))])
      .status === 0
  );
}

export function endNaps(): void {
  spawnSync("pkill", ["-f", napPattern("[0-9.]+")]);
}

export type ToolMode = "code-only" | "both" | "direct";

export async function setToolMode(
  harness: TestAppHarness,
  mode: ToolMode,
): Promise<void> {
  const response = await harness.app.request(
    `/api/v1/plugins/${BB_HARNESS_PLUGIN_ID}/settings`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ values: { toolMode: mode } }),
    },
  );
  if (!response.ok) {
    throw new Error(
      `the tool mode was not set: ${response.status} ${await response.text()}`,
    );
  }
}

export async function setIdleCompactTokens(
  harness: TestAppHarness,
  tokens: number,
): Promise<void> {
  const response = await harness.app.request(
    `/api/v1/plugins/${BB_HARNESS_PLUGIN_ID}/settings`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ values: { idleCompactTokens: tokens } }),
    },
  );
  if (!response.ok) {
    throw new Error(
      `the size to compact at was not set: ${response.status} ${await response.text()}`,
    );
  }
}

export function turnOnBbHarness(harness: Pick<TestAppHarness, "db">): void {
  setExperiments(harness.db, { bbHarness: true });
}

const serverCacheKey = createHash("sha256")
  .update(BB_HARNESS_PLUGIN_ID)
  .digest("hex");

let serverBuildTemplate: string;
let snapshot: Promise<void> | undefined;

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "bb-harness-build-"));
  serverBuildTemplate = join(dir, "server");
  snapshot = undefined;
  return () => rm(dir, { recursive: true, force: true });
});

export async function installBbHarnessPlugin(
  harness: Pick<TestAppHarness, "config" | "pluginService">,
): ReturnType<TestAppHarness["pluginService"]["install"]> {
  const cache = join(
    harness.config.dataDir,
    "plugins",
    CORE_PLUGIN_DIRECTORIES.runtime,
    "server",
    serverCacheKey,
  );
  const fresh = !existsSync(cache);
  if (fresh && snapshot) {
    await snapshot;
    await cp(serverBuildTemplate, cache, { recursive: true });
  }

  const entry = await harness.pluginService.install("builtin:bb-harness", {
    kind: "root",
  });
  if (fresh && !snapshot && entry.status === "running" && existsSync(cache)) {
    snapshot = cp(cache, serverBuildTemplate, { recursive: true });
    await snapshot;
  }
  return entry;
}

export async function installAiServices(
  harness: Pick<TestAppHarness, "pluginService">,
): Promise<void> {
  const entry = await harness.pluginService.install("builtin:ai-services", {
    kind: "root",
  });
  if (entry.status !== "running") {
    throw new Error(
      `the AI services plugin is ${entry.statusDetail ?? entry.status}`,
    );
  }
}

export async function installBbHarness(
  harness: TestAppHarness,
  mode?: ToolMode,
): Promise<void> {
  turnOnBbHarness(harness);
  const entry = await installBbHarnessPlugin(harness);
  if ((entry.statusDetail ?? entry.status) !== "running") {
    throw new Error(
      `bb harness plugin is ${entry.statusDetail ?? entry.status}`,
    );
  }
  if (mode !== undefined) {
    await setToolMode(harness, mode);
  }
}

export function toolLine(name: string, input: Record<string, unknown>): string {
  return `/tool ${name} ${JSON.stringify(input)}`;
}

export function scriptLine(code: string): string {
  return toolLine("codemode", { code });
}

export interface EchoAsked {
  model: string;
  messages: readonly { role: string; content: unknown }[];
  options: { cacheRetention?: string; sessionId?: string } | undefined;
}

export interface EchoReply {
  text?: string;
  error?: string;
  toolCall?: { name: string; arguments: Record<string, unknown> };
}

export interface TestSeam {
  crashOnClose?: boolean;
  unreachableAfterMs?: number;
  startWithinMs?: number;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  idleAfterMs?: number;
  keepRecentTokens?: number;
  echo?: {
    tokensPerSecond?: number;
    contextWindow?: number;
    longCacheSeconds?: number;
    answer?: (asked: EchoAsked) => EchoReply | undefined;
  };
}

export const FAST_ECHO = { echo: { tokensPerSecond: 4_000 } };

export function setSeam(seam: TestSeam): void {
  (globalThis as Record<string, unknown>).__bbHarnessTestSeam = seam;
}

export type HostHandler = (
  input: unknown,
  context: unknown,
) => unknown | Promise<unknown>;

let machinesMade = 0;

export async function importHostHandlers(): Promise<
  Record<string, HostHandler>
> {
  machinesMade += 1;
  const entry = (await import(
    `${join(BB_HARNESS_PLUGIN_ROOT, "host.ts")}?machine=${machinesMade}`
  )) as { default: { handlers: Record<string, HostHandler> } };
  return entry.default.handlers;
}

export async function loadHostHandlers(): Promise<void> {
  await importHostHandlers();
}

export function hostMethodName(wireMethod: string): string {
  return wireMethod.replace("svc.bb--harness.machine.", "");
}

export interface Machine {
  hostId: string;
  methods: string[];
  inputs: { method: string; input: unknown }[];
  stop(): void;
}

export function connectMachine(
  harness: TestAppHarness,
  name: string,
  options: { id?: string; dataDir?: string } = {},
): Machine {
  const { host, session } = seedHostSession(harness.deps, {
    name,
    id: options.id,
  });
  const running = new Map<string, AbortController>();
  const lifecycle = new AbortController();
  const handlers = importHostHandlers();
  const dataDir = options.dataDir ?? join(tmpdir(), `bb-machine-${host.id}`);
  const machine: Machine = {
    hostId: host.id,
    methods: [],
    inputs: [],
    stop() {
      lifecycle.abort();
      for (const call of running.values()) {
        call.abort();
      }
      responder.unregister();
    },
  };
  const responder = registerHostRpcResponder(harness, {
    hostId: host.id,
    sessionId: session.id,
    handle: async (request) => {
      const command = request.command;
      if (command.type === "plugin.host.cancel") {
        running.get(command.callId)?.abort();
        return { ok: true, result: { cancelled: true } };
      }
      if (command.type === "plugin.host.dispose") {
        for (const call of running.values()) {
          call.abort();
        }
        return { ok: true, result: { disposed: true } } as never;
      }
      if (
        command.type === "environment.hook.run" ||
        command.type === "environment.retire"
      ) {
        return { ok: true, result: {} } as never;
      }
      if (command.type === "environment.attach") {
        return {
          ok: true,
          result: {
            path: command.path,
            branchName: null,
            defaultBranch: "main",
            isGitRepo: true,
            isWorktree: true,
          },
        } as never;
      }
      if (command.type !== "plugin.host.call") {
        throw new Error(`Unexpected RPC ${command.type}`);
      }
      const handler = (await handlers)[command.method];
      if (handler === undefined) {
        throw new Error(`The host entry has no method ${command.method}`);
      }
      const method = hostMethodName(command.method);
      machine.methods.push(method);
      machine.inputs.push({ method, input: command.input });
      const abort = new AbortController();
      running.set(command.callId, abort);
      try {
        const output = await handler(command.input, {
          signal: abort.signal,
          lifecycle: { signal: lifecycle.signal },
          experimental_paths: { dataDir, tempDir: tmpdir() },
          experimental_emitSignal: async () => {
            throw new Error("not available in this test");
          },
          experimental_watch: async () => {
            throw new Error("not available in this test");
          },
          experimental_retainWorker: () => ({ dispose: async () => {} }),
        });
        return { ok: true, result: { output: output as never } };
      } catch (error) {
        return {
          ok: false,
          errorCode: "plugin_host_handler_failed",
          errorMessage: error instanceof Error ? error.message : String(error),
        };
      } finally {
        running.delete(command.callId);
      }
    },
  });
  return machine;
}

const listeners = new WeakMap<TestAppHarness, ReturnType<typeof serve>>();

export async function listen(
  harness: TestAppHarness,
): Promise<() => Promise<void>> {
  const port = await new Promise<number>((listening) => {
    const server = serve(
      { hostname: "127.0.0.1", port: 0, fetch: harness.app.fetch },
      (info) => listening(info.port),
    );
    listeners.set(harness, server);
  });
  harness.config.serverPort = port;
  harness.pluginService.bindSdk({ baseUrl: `http://127.0.0.1:${port}` });
  return () =>
    new Promise<void>((closed) => {
      listeners.get(harness)?.close(() => closed());
    });
}

export interface ItemRow {
  id: string;
  type: string;
  status?: string;
  parentToolCallId?: string;
  [field: string]: unknown;
}

function itemsOf(rows: StoredRow[], eventType: string): ItemRow[] {
  return rows
    .filter((row) => row.type === eventType)
    .map((row) => row.data.item as ItemRow);
}

export function startedItems(
  harness: TestAppHarness,
  threadId: string,
): ItemRow[] {
  return itemsOf(storedRows(harness, threadId), "item/started");
}

export function completedItems(
  harness: TestAppHarness,
  threadId: string,
): ItemRow[] {
  return itemsOf(storedRows(harness, threadId), "item/completed");
}

export function toolItems(items: ItemRow[]): ItemRow[] {
  return items.filter(
    (item) => item.type !== "agentMessage" && item.type !== "reasoning",
  );
}

export function scriptRow(items: ItemRow[]): ItemRow | undefined {
  return items.find(
    (item) => item.type === "toolCall" && item.tool === "codemode",
  );
}

export function lastAnswer(harness: TestAppHarness, threadId: string): string {
  return String(
    completedItems(harness, threadId)
      .filter((item) => item.type === "agentMessage")
      .at(-1)?.text,
  );
}
