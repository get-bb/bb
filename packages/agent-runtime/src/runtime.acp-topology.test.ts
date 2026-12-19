import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { ThreadEvent } from "@bb/domain";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { createProcessLifeline } from "@bb/test-helpers";
import { createAgentRuntime } from "./runtime.js";
import {
  createScriptedEchoLaunch,
  fullRuntimeOptions,
  waitForRuntimeState,
  waitForThreadTurnCompleted,
  withBridgeLaunch,
} from "./test/runtime-test-harness.js";
import type { AgentRuntime } from "./types.js";

const acpBridgeModulePath = fileURLToPath(
  new URL("../../provider-bridge-acp/src/bridge/bridge.ts", import.meta.url),
);
const fakeAgentPath = fileURLToPath(
  new URL(
    "../../provider-bridge-acp/src/bridge/fake-acp-agent.mjs",
    import.meta.url,
  ),
);

describe("acp process topology", () => {
  let workspaceDir: string;
  const runtimes: AgentRuntime[] = [];

  beforeEach(() => {
    workspaceDir = mkdtempSync(join(tmpdir(), "bb-acp-topology-"));
  });

  afterEach(async () => {
    await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
    rmSync(workspaceDir, { recursive: true, force: true });
  });

  it("adopts the staged OMP answer after releasing the rewind lease, without another fork", async () => {
    const events: ThreadEvent[] = [];
    const requestLog = join(workspaceDir, "requests.jsonl");
    const sessionId = randomUUID();
    const dir = join(workspaceDir, "sessions", "project");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `source_${sessionId}.jsonl`),
      [
        { type: "session", version: 3, id: sessionId },
        {
          type: "message",
          id: "one",
          parentId: null,
          message: { role: "user", content: "question" },
        },
        {
          type: "message",
          id: "two",
          parentId: "one",
          message: { role: "assistant", content: "answer" },
        },
      ]
        .map((row) => JSON.stringify(row))
        .join("\n"),
    );
    const runtime = withBridgeLaunch(
      createAgentRuntime({
        workspacePath: workspaceDir,
        onEvent: (event) => events.push(event),
        onToolCall: async () => ({ contentItems: [], success: true }),
      }),
      createScriptedEchoLaunch({
        pluginId: "provider-acp",
        modulePath: acpBridgeModulePath,
        providerOptions: {
          acpDialect: "omp",
          acpLaunchSpec: {
            displayName: "OMP",
            command: process.execPath,
            args: [fakeAgentPath],
            env: {
              PI_CODING_AGENT_DIR: workspaceDir,
              OMP_PROFILE: "default",
              FAKE_ACP_FORK_SESSION: "1",
              FAKE_ACP_RESUME_SESSION: "1",
              FAKE_ACP_REQUEST_LOG: requestLog,
            },
          },
        },
      }),
    );
    runtimes.push(runtime);
    const context = {
      environmentId: "env-1",
      projectId: "proj-1",
      threadId: "thread-1",
      providerId: "acp-omp",
      options: fullRuntimeOptions,
    };
    const prepared = await runtime.prepareThreadRewind({
      ...context,
      leaseId: "lease-1",
      sourceProviderThreadId: sessionId,
      retainThroughProviderCheckpoint: JSON.stringify({
        action: "replace",
        role: "assistant",
        length: 6,
        digest: createHash("sha256").update("answer").digest("hex"),
        createdAt: 0,
        text: "edited",
      }),
    });
    await runtime.discardThreadRewind({ leaseId: "lease-1" });
    expect(events.some((event) => event.type === "thread/identity")).toBe(
      false,
    );
    await runtime.resumeThread({ ...context, ...prepared });
    await runtime.runTurn({
      threadId: context.threadId,
      options: context.options,
      additionalDirectories: [],
      additionalWorkspaceWriteRoots: [],
      clientRequestId: "creq_222222225t",
      input: [{ type: "text", text: "next", mentions: [] }],
    });
    await waitForThreadTurnCompleted({ events, threadId: context.threadId });
    const calls = readFileSync(requestLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((call) =>
        [
          "session/fork",
          "session/new",
          "session/resume",
          "session/prompt",
        ].includes(call.method),
      );
    expect(calls.map((call) => [call.method, call.params.sessionId])).toEqual([
      ["session/resume", prepared.providerThreadId],
      ["session/resume", prepared.providerThreadId],
      ["session/prompt", prepared.providerThreadId],
    ]);
  });

  it("reaps the agent under construction when the runtime times out thread construction", async () => {
    const setTimeoutReal = setTimeout;
    const readyFile = join(workspaceDir, "agent-ready");
    const lifeline = await createProcessLifeline();
    onTestFinished(() => lifeline.close());
    const lifelinePreloadPath = join(workspaceDir, "agent-lifeline.mjs");
    writeFileSync(lifelinePreloadPath, lifeline.holdSource("agent"));
    const runtime = withBridgeLaunch(
      createAgentRuntime({
        workspacePath: workspaceDir,
        env: {},
        onEvent: () => {},
        onProcessExit: () => {},
        onToolCall: async () => ({ contentItems: [], success: true }),
        threadCreation: { requestTimeoutMs: 300 },
      }),
      createScriptedEchoLaunch({
        pluginId: "provider-acp",
        digest: "acp-v1",
        modulePath: acpBridgeModulePath,
        capabilities: { fork: "tip" },
        providerOptions: {
          acpLaunchSpec: {
            displayName: "Fake ACP",
            command: process.execPath,
            args: [
              "--import",
              pathToFileURL(lifelinePreloadPath).href,
              fakeAgentPath,
            ],
            env: {
              FAKE_ACP_SESSION_NEW_DELAY_MS: "60000",
              FAKE_ACP_READY_FILE: readyFile,
            },
          },
        },
      }),
    );
    runtimes.push(runtime);

    await runtime.ensureProvider({ providerId: "acp" });
    const constructionDeadlines: Array<() => void> = [];
    const constructionTimeout = vi
      .fn<typeof setTimeout>()
      .mockImplementation((callback, delay, ...args) => {
        if (delay !== 300) return setTimeoutReal(callback, delay, ...args);
        const timer = setTimeoutReal(callback, 60_000, ...args);
        constructionDeadlines.push(() => {
          clearTimeout(timer);
          callback(...args);
        });
        return timer;
      });
    vi.stubGlobal("setTimeout", constructionTimeout);
    try {
      const outcome = runtime
        .startThread({
          environmentId: "env-1",
          projectId: "p1",
          providerId: "acp",
          threadId: "t1",
          options: fullRuntimeOptions,
        })
        .then(
          () => null,
          (error: unknown) => error,
        );
      await waitForRuntimeState({
        label: "the agent and its construction deadline are ready",
        predicate: () =>
          existsSync(readyFile) && constructionDeadlines.length === 1,
        timeoutMs: 10_000,
      });
      vi.unstubAllGlobals();
      const expire = constructionDeadlines[0];
      if (expire === undefined)
        throw new Error("No construction deadline was armed");
      expire();
      const error = await outcome;
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).toMatch(/timed out/i);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(runtime.hasThread("t1")).toBe(false);
    const [agent] = await lifeline.waitForHolders(1);
    await agent?.exited;
    expect(runtime.listRunningProviders()).toEqual([]);
  }, 30_000);
});
