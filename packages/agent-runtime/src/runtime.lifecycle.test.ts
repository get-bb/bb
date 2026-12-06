import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadEvent } from "@bb/domain";
import { JsonRpcRequestTimeoutError } from "@bb/provider-bridge-protocol/bridge-kit";
import { promptTextInput } from "./test/prompt-input.js";
import {
  createScriptedEchoLaunch,
  createScriptedEchoRequestRecord,
  createScriptedEchoRuntime,
  fullRuntimeOptions,
  wait,
  waitForThreadAgentMessageText,
  waitForThreadTurnCompleted,
  waitForThreadTurnStarted,
  type ScriptedEchoRequestRecord,
} from "./test/runtime-test-harness.js";

function recordedMethods(record: ScriptedEchoRequestRecord): string[] {
  return record.read().map((request) => request.method);
}

describe("createAgentRuntime lifecycle", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "bb-runtime-test-"));
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  describe("thread setup and configuration", () => {
    it.each([
      {
        method: "start",
        requestTimeoutMs: undefined,
        advanceMs: 30_001,
        timesOut: false,
      },
      {
        method: "resume",
        requestTimeoutMs: undefined,
        advanceMs: 30_001,
        timesOut: false,
      },
      {
        method: "resume",
        requestTimeoutMs: 500,
        advanceMs: 501,
        timesOut: true,
      },
    ] as const)(
      "uses the construction deadline for thread/$method (requestTimeoutMs=$requestTimeoutMs)",
      async ({ method, requestTimeoutMs, advanceMs, timesOut }) => {
        const realSetTimeout = setTimeout;
        const sleepReal = (ms: number): Promise<void> =>
          new Promise((resolve) => {
            realSetTimeout(resolve, ms);
          });
        vi.useFakeTimers();
        const record = createScriptedEchoRequestRecord();
        const runtime = createScriptedEchoRuntime({
          runtime: {
            workspacePath: tmpDir,
            env: record.env,
            onEvent: () => undefined,
            threadCreation: { requestTimeoutMs },
          },
          launch: { scripted: { startDelayMs: 1_500 } },
        });
        let settled = false;
        const threadArgs = {
          environmentId: "env-1",
          threadId: "t1",
          projectId: "p1",
          providerId: "fake",
          options: fullRuntimeOptions,
        };
        const construction =
          method === "start"
            ? runtime.startThread(threadArgs)
            : runtime.resumeThread({
                ...threadArgs,
                providerThreadId: "prov-1",
              });
        const constructionOutcome = construction.then(
          (result) => ({ status: "resolved" as const, result }),
          (error: unknown) => ({ status: "rejected" as const, error }),
        );
        void constructionOutcome.then(() => {
          settled = true;
        });

        try {
          for (
            let attempt = 0;
            record.last(`thread/${method}`) === undefined;
            attempt += 1
          ) {
            if (attempt >= 1_000) {
              throw new Error(`The bridge never received thread/${method}`);
            }
            await sleepReal(10);
          }
          await vi.advanceTimersByTimeAsync(advanceMs);

          if (timesOut) {
            expect(await constructionOutcome).toEqual({
              status: "rejected",
              error: new JsonRpcRequestTimeoutError(`thread/${method}`),
            });
            expect(runtime.hasThread("t1")).toBe(false);
            expect(runtime.getProviderSession("t1")).toBeNull();
          } else {
            expect(settled).toBe(false);
            expect(await constructionOutcome).toEqual({
              status: "resolved",
              result: { providerThreadId: "prov-1" },
            });
          }
        } finally {
          vi.useRealTimers();
          await runtime.shutdown();
        }
      },
    );

    it("rejects missing threads and routes live subagent actions", async () => {
      const record = createScriptedEchoRequestRecord();
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          onEvent: () => undefined,
        },
      });

      try {
        await expect(runtime.listSubagents("missing")).rejects.toThrow(
          'No provider associated with thread "missing"',
        );
        expect(record.last("subagent/list")).toBeUndefined();

        await runtime.startThread({
          environmentId: "env-1",
          threadId: "t1",
          projectId: "p1",
          providerId: "fake",
          options: fullRuntimeOptions,
        });
        await expect(runtime.listSubagents("t1")).resolves.toEqual([
          {
            childRef: "child-1",
            parentToolCallId: "call-1",
            label: "Scripted child",
            subagentType: "general-purpose",
            status: "running",
          },
        ]);

        const text = "Exact follow-up 😀 مراجعة";
        await expect(
          runtime.tellSubagent({
            threadId: "t1",
            childRef: "child-1",
            clientRequestId: "creq_23456789aa",
            options: fullRuntimeOptions,
            text,
          }),
        ).resolves.toEqual({ childRef: "child-1", messageId: "message-1" });
        expect(record.last("subagent/tell")?.params).toMatchObject({ text });

        await expect(
          runtime.cancelSubagent({
            threadId: "t1",
            childRef: "child-1",
            clientRequestId: "creq_23456789ac",
            options: fullRuntimeOptions,
          }),
        ).resolves.toEqual({ childRef: "child-1", status: "cancelled" });
      } finally {
        await runtime.shutdown();
      }
    });

    it("surfaces unsupported providers and missing children without discarding the thread", async () => {
      const record = createScriptedEchoRequestRecord();
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          onEvent: () => undefined,
        },
        launch: { scripted: { unsupportedMethods: ["subagent/tell"] } },
      });

      try {
        await runtime.startThread({
          environmentId: "env-1",
          threadId: "t1",
          projectId: "p1",
          providerId: "fake",
          options: fullRuntimeOptions,
        });
        await expect(
          runtime.tellSubagent({
            threadId: "t1",
            childRef: "child-1",
            clientRequestId: "creq_23456789ae",
            options: fullRuntimeOptions,
            text: "unsupported",
          }),
        ).rejects.toThrow("Method not found: subagent/tell");

        await expect(
          runtime.cancelSubagent({
            threadId: "t1",
            childRef: "missing-child",
            clientRequestId: "creq_23456789af",
            options: fullRuntimeOptions,
          }),
        ).rejects.toThrow("Unknown subagent: missing-child");
        expect(runtime.hasThread("t1")).toBe(true);
      } finally {
        await runtime.shutdown();
      }
    });

    it("times out and cancels a subagent tell without blocking later actions", async () => {
      const realSetTimeout = setTimeout;
      const sleepReal = (ms: number): Promise<void> =>
        new Promise((resolve) => {
          realSetTimeout(resolve, ms);
        });
      const record = createScriptedEchoRequestRecord();
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          onEvent: () => undefined,
          threadCreation: { requestTimeoutMs: 60_000 },
        },
        launch: { scripted: { swallowMethods: ["subagent/tell"] } },
      });

      try {
        await runtime.startThread({
          environmentId: "env-1",
          threadId: "t1",
          projectId: "p1",
          providerId: "fake",
          options: fullRuntimeOptions,
        });
        vi.useFakeTimers();
        let settled = false;
        const tell = runtime.tellSubagent({
          threadId: "t1",
          childRef: "child-1",
          clientRequestId: "creq_23456789ab",
          options: fullRuntimeOptions,
          text: "hello",
        });
        const outcome = tell.then(
          (result) => ({ status: "resolved" as const, result }),
          (error: unknown) => ({ status: "rejected" as const, error }),
        );
        void outcome.then(() => {
          settled = true;
        });
        for (
          let attempt = 0;
          record.last("subagent/tell") === undefined;
          attempt += 1
        ) {
          if (attempt >= 1_000) {
            throw new Error("The bridge never received subagent/tell");
          }
          await sleepReal(10);
        }
        await vi.advanceTimersByTimeAsync(30_001);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(29_999);
        expect(await outcome).toEqual({
          status: "rejected",
          error: new JsonRpcRequestTimeoutError("subagent/tell"),
        });
        vi.useRealTimers();
        await expect(
          runtime.cancelSubagent({
            threadId: "t1",
            childRef: "child-1",
            clientRequestId: "creq_23456789ah",
            options: fullRuntimeOptions,
          }),
        ).resolves.toEqual({ childRef: "child-1", status: "cancelled" });
      } finally {
        vi.useRealTimers();
        await runtime.shutdown();
      }

      const requests = record.read();
      const tellIndex = requests.findIndex(
        (request) => request.method === "subagent/tell",
      );
      expect(requests.slice(tellIndex + 1)).toContainEqual(
        expect.objectContaining({
          method: "notifications/cancelled",
          params: expect.objectContaining({ requestId: expect.any(Number) }),
        }),
      );
    });

    it("fails session construction when the thread/start result carries no providerThreadId", async () => {
      const record = createScriptedEchoRequestRecord();
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          onEvent: () => {},
        },
        launch: { scripted: { answerStartWithoutIdentity: true } },
      });

      try {
        await expect(
          runtime.startThread({
            environmentId: "env-1",
            threadId: "t1",
            projectId: "p1",
            providerId: "fake",
            options: fullRuntimeOptions,
          }),
        ).rejects.toThrow(
          /Invalid JSON-RPC result for thread\/start: providerThreadId/,
        );
        expect(runtime.hasThread("t1")).toBe(false);
        expect(runtime.getProviderSession("t1")).toBeNull();
        expect(record.last("thread/stop")?.params).toMatchObject({
          threadId: "t1",
          intent: "release",
        });
      } finally {
        await runtime.shutdown();
      }
    });

    it("fails session construction when the thread/resume result carries no providerThreadId", async () => {
      const record = createScriptedEchoRequestRecord();
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          onEvent: () => {},
        },
        launch: { scripted: { answerStartWithoutIdentity: true } },
      });

      try {
        await expect(
          runtime.resumeThread({
            environmentId: "env-1",
            threadId: "t1",
            projectId: "p1",
            providerThreadId: "old-prov-123",
            providerId: "fake",
            options: fullRuntimeOptions,
          }),
        ).rejects.toThrow(
          /Invalid JSON-RPC result for thread\/resume: providerThreadId/,
        );
        expect(runtime.hasThread("t1")).toBe(false);
        expect(runtime.getProviderSession("t1")).toBeNull();
        expect(record.last("thread/stop")?.params).toMatchObject({
          threadId: "t1",
          providerThreadId: "old-prov-123",
          intent: "release",
        });
      } finally {
        await runtime.shutdown();
      }
    });

    it("forgets a thread whose thread/resume request was rejected", async () => {
      const record = createScriptedEchoRequestRecord();
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          onEvent: () => {},
        },
        launch: {
          scripted: {
            failMethods: [
              { method: "thread/resume", message: "resume refused", times: 1 },
            ],
          },
        },
      });
      const resume = {
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerThreadId: "old-prov-123",
        providerId: "fake",
        options: fullRuntimeOptions,
      };

      try {
        await expect(runtime.resumeThread(resume)).rejects.toThrow(
          "resume refused",
        );
        expect(runtime.hasThread("t1")).toBe(false);
        expect(runtime.getProviderSession("t1")).toBeNull();
        expect(record.last("thread/stop")?.params).toMatchObject({
          threadId: "t1",
          providerThreadId: "old-prov-123",
          intent: "release",
        });

        await expect(
          runtime.resumeThread({
            ...resume,
            bridgeLaunch: createScriptedEchoLaunch({
              digest: "resume-success",
            }),
          }),
        ).resolves.toEqual({ providerThreadId: "old-prov-123" });
        expect(runtime.hasThread("t1")).toBe(true);
      } finally {
        await runtime.shutdown();
      }
    });

    it("merges runtime shell env with per-thread context on start", async () => {
      const record = createScriptedEchoRequestRecord();
      const events: ThreadEvent[] = [];
      const threadStorageRootPath = join(tmpDir, "thread-storage");
      const contributedEnv = [
        {
          name: "PATH",
          value: "/plugin/bin",
          source: { plugin: "env-test" },
          reason: "Use the plugin toolchain",
          recordValue: false,
        },
        {
          name: "AUTH_PROXY_URL",
          value: { serverPath: "/plugins/env-test/auth" },
          source: { plugin: "env-test" },
          reason: "Use the authenticated server proxy",
          recordValue: false,
        },
      ] as const;
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          threadStorageRootPath,
          env: record.env,
          shellEnv: {
            PATH: "/tmp/bb-bin:/usr/bin",
            BB_HOST_DAEMON_PORT: "3002",
            BB_PROJECT_ID: "wrong-project",
            BB_SERVER_URL: "http://127.0.0.1:3334",
            BB_THREAD_ID: "wrong-thread",
          },
          onEvent: (event) => events.push(event),
        },
      });

      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        contributedEnv,
        options: fullRuntimeOptions,
      });

      const threadStart = record.last("thread/start");
      expect(threadStart).toBeDefined();
      expect(threadStart?.params).toEqual(
        expect.objectContaining({
          threadId: "t1",
          cwd: tmpDir,
          options: expect.objectContaining({
            envVars: {
              PATH: "/plugin/bin",
              AUTH_PROXY_URL: "http://127.0.0.1:3334/plugins/env-test/auth",
              BB_HOST_DAEMON_PORT: "3002",
              BB_PROJECT_ID: "p1",
              BB_SERVER_URL: "http://127.0.0.1:3334",
              BB_THREAD_STORAGE: join(threadStorageRootPath, "t1"),
              BB_THREAD_ID: "t1",
              BB_ENVIRONMENT_ID: "env-1",
            },
          }),
        }),
      );
      expect(
        events.find((event) => event.type === "provider.env-resolved"),
      ).toMatchObject({
        entries: expect.arrayContaining([
          {
            name: "PATH",
            source: { plugin: "env-test" },
            reason: "Use the plugin toolchain",
          },
          {
            name: "AUTH_PROXY_URL",
            source: { plugin: "env-test" },
            reason: "Use the authenticated server proxy",
          },
        ]),
      });
      expect(JSON.stringify(events)).not.toContain("/plugins/env-test/auth");

      await runtime.runTurn({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: [],
        clientRequestId: "creq_222222224c",
        threadId: "t1",
        input: [promptTextInput({ text: "follow up" })],
        contributedEnv,
        options: fullRuntimeOptions,
      });
      expect(
        events.filter((event) => event.type === "provider.env-resolved"),
      ).toHaveLength(1);

      await runtime.shutdown();
    });

    it("reinjects rotated machine credentials on the next turn and resume", async () => {
      const record = createScriptedEchoRequestRecord();
      const events: ThreadEvent[] = [];
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          onEvent: (event) => events.push(event),
        },
      });
      const credentials = (value: string) => [
        {
          name: "GH_TOKEN",
          value,
          source: { core: "machine-git" as const },
          reason: "Server gh login",
          recordValue: false,
        },
      ];
      try {
        await runtime.startThread({
          environmentId: "env-1",
          projectId: "p1",
          threadId: "git-thread",
          providerId: "fake",
          contributedEnv: credentials("first-git-token"),
          options: fullRuntimeOptions,
        });
        await runtime.runTurn({
          additionalDirectories: [],
          additionalWorkspaceWriteRoots: [],
          clientRequestId: "creq_222222224c",
          threadId: "git-thread",
          input: [promptTextInput({ text: "rotated-git-token" })],
          contributedEnv: credentials("rotated-git-token"),
          options: fullRuntimeOptions,
        });
        expect(record.last("turn/start")?.params).toMatchObject({
          options: { envVars: { GH_TOKEN: "rotated-git-token" } },
        });
        await waitForThreadAgentMessageText({
          events,
          providerId: "fake",
          runtime,
          text: "rotated-git-token",
          threadId: "git-thread",
        });
        await runtime.resumeThread({
          environmentId: "env-1",
          threadId: "git-resumed",
          providerId: "fake",
          providerThreadId: "old-git-thread",
          contributedEnv: credentials("resumed-git-token"),
          options: fullRuntimeOptions,
        });
        expect(record.last("thread/resume")?.params).toMatchObject({
          options: { envVars: { GH_TOKEN: "resumed-git-token" } },
        });
        expect(
          JSON.stringify(
            events.filter((event) => event.type === "provider.env-resolved"),
          ),
        ).not.toContain("first-git-token");
        expect(
          JSON.stringify(
            events.filter((event) => event.type === "provider.env-resolved"),
          ),
        ).not.toContain("resumed-git-token");
        expect(
          events.filter((event) => event.type === "provider.env-resolved"),
        ).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              entries: expect.arrayContaining([
                {
                  name: "GH_TOKEN",
                  source: { core: "machine-git" },
                  reason: "Server gh login",
                },
              ]),
            }),
          ]),
        );
      } finally {
        await runtime.shutdown();
      }
    });

    it("removes project overrides from a reused runtime on the next turn", async () => {
      const record = createScriptedEchoRequestRecord();
      const events: ThreadEvent[] = [];
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          onEvent: (event) => events.push(event),
        },
      });
      try {
        await runtime.startThread({
          environmentId: "env-project",
          projectId: "project-a",
          threadId: "project-thread",
          providerId: "fake",
          options: fullRuntimeOptions,
          contributedEnv: [
            {
              name: "PROJECT_SECRET",
              value: "project-private",
              reason: "Project",
              source: { core: "project-environment" },
              recordValue: false,
            },
          ],
        });
        expect(record.last("thread/start")?.params).toMatchObject({
          options: { envVars: { PROJECT_SECRET: "project-private" } },
        });
        await runtime.runTurn({
          additionalDirectories: [],
          additionalWorkspaceWriteRoots: [],
          threadId: "project-thread",
          clientRequestId: "creq_222222224d",
          input: [promptTextInput({ text: "removed" })],
          options: fullRuntimeOptions,
          contributedEnv: [],
        });
        const options = record.last("turn/start")?.params?.options;
        expect(options).toHaveProperty("envVars.BB_PROJECT_ID", "project-a");
        expect(options).not.toHaveProperty("envVars.PROJECT_SECRET");
        expect(
          JSON.stringify(
            events.filter((event) => event.type === "provider.env-resolved"),
          ),
        ).not.toContain("project-private");
      } finally {
        await runtime.shutdown();
      }
    });

    it("drops unresolved server paths without preventing thread start", async () => {
      const record = createScriptedEchoRequestRecord();
      const events: ThreadEvent[] = [];
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          shellEnv: { PATH: "/usr/bin" },
          onEvent: (event) => events.push(event),
        },
      });

      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        contributedEnv: [
          {
            name: "AUTH_PROXY_URL",
            value: { serverPath: "/plugins/env-test/auth" },
            source: { plugin: "env-test" },
            reason: "Use the authenticated server proxy",
            recordValue: false,
          },
        ],
        options: fullRuntimeOptions,
      });

      const threadStart = record.last("thread/start");
      expect(threadStart).toBeDefined();
      expect(threadStart?.params).toEqual(
        expect.objectContaining({
          options: expect.objectContaining({
            envVars: expect.not.objectContaining({
              AUTH_PROXY_URL: expect.anything(),
            }),
          }),
        }),
      );
      expect(
        events.find((event) => event.type === "provider.env-resolved"),
      ).toMatchObject({
        entries: expect.arrayContaining([
          {
            name: "AUTH_PROXY_URL",
            source: { plugin: "env-test" },
            reason:
              "Use the authenticated server proxy (dropped: no BB_SERVER_URL)",
          },
        ]),
      });
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "provider/warning",
          category: "config",
          summary:
            'Dropped environment variable "AUTH_PROXY_URL" from plugin "env-test".',
        }),
      );

      await runtime.shutdown();
    });

    it("does not configure provider skills unless skill roots are supplied", async () => {
      const record = createScriptedEchoRequestRecord();
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          onEvent: () => undefined,
        },
      });

      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
      });

      expect(recordedMethods(record)).toContain("thread/start");
      expect(recordedMethods(record)).not.toContain("skills/configure");

      await runtime.shutdown();
    });

    it("configures provider skills from runtime skill roots before thread start", async () => {
      const record = createScriptedEchoRequestRecord();
      const skillRootPath = join(tmpDir, "skill-root");
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          skillRoots: [
            {
              id: "bb-cli",
              path: skillRootPath,
              skills: [{ name: "bb-cli", description: "Use the bb CLI." }],
            },
          ],
          onEvent: () => undefined,
        },
      });

      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "codex",
        options: fullRuntimeOptions,
      });

      expect(record.last("skills/configure")?.params).toEqual({
        roots: [
          {
            id: "bb-cli",
            path: skillRootPath,
            skills: [{ name: "bb-cli", description: "Use the bb CLI." }],
          },
        ],
      });
      const methods = recordedMethods(record);
      expect(methods.indexOf("skills/configure")).toBeGreaterThan(-1);
      expect(methods.indexOf("thread/start")).toBeGreaterThan(-1);
      expect(methods.indexOf("skills/configure")).toBeLessThan(
        methods.indexOf("thread/start"),
      );

      await runtime.shutdown();
    });

    it("carries changed settings on the next turn without rebuilding the session", async () => {
      const record = createScriptedEchoRequestRecord();
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          onEvent: () => undefined,
        },
      });

      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        instructions: "Initial instructions",
        options: {
          ...fullRuntimeOptions,
          permissionMode: "auto",
          permissionScope: "workspace",
          approvalReviewer: "automatic",
          permissionEscalation: "ask",
          providerOptions: {
            memoryEnabled: true,
            providerSubagentsEnabled: true,
          },
        },
      });
      const methodsBeforeTurn = recordedMethods(record).length;

      await runtime.runTurn({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: [],
        clientRequestId: "creq_222222224h",
        threadId: "t1",
        input: [promptTextInput({ text: "follow up" })],
        instructions: "Updated instructions",
        options: {
          ...fullRuntimeOptions,
          model: "test-model-2",
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "deny",
          reasoningLevel: "high",
          providerOptions: {
            memoryEnabled: false,
            providerSubagentsEnabled: false,
            workflowsEnabled: true,
          },
        },
      });

      expect(recordedMethods(record).slice(methodsBeforeTurn)).toEqual([
        "turn/start",
      ]);
      expect(record.last("thread/start")?.params).toMatchObject({
        options: {
          model: "test-model",
          permissionMode: "auto",
          permissionScope: "workspace",
          approvalReviewer: "automatic",
          permissionEscalation: "ask",
          reasoningLevel: "medium",
          providerOptions: {
            memoryEnabled: true,
            providerSubagentsEnabled: true,
          },
        },
      });
      expect(record.last("turn/start")?.params).toMatchObject({
        clientRequestId: "creq_222222224h",
        options: {
          instructions: "Updated instructions",
          model: "test-model-2",
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "deny",
          reasoningLevel: "high",
          serviceTier: "default",
          providerOptions: {
            memoryEnabled: false,
            providerSubagentsEnabled: false,
            workflowsEnabled: true,
          },
        },
      });

      await runtime.shutdown();
    });

    it("passes the workspace cwd when resuming a thread", async () => {
      const record = createScriptedEchoRequestRecord();
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          shellEnv: {
            PATH: "/tmp/bb-bin:/usr/bin",
            BB_HOST_DAEMON_PORT: "3002",
            BB_SERVER_URL: "http://127.0.0.1:3334",
          },
          onEvent: () => undefined,
        },
      });

      await runtime.resumeThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerThreadId: "prov-1",
        providerId: "fake",
        options: fullRuntimeOptions,
      });

      const resume = record.last("thread/resume");
      expect(resume).toBeDefined();
      expect(resume?.params).toEqual(
        expect.objectContaining({
          threadId: "t1",
          providerThreadId: "prov-1",
          cwd: tmpDir,
          options: expect.objectContaining({
            envVars: {
              PATH: "/tmp/bb-bin:/usr/bin",
              BB_HOST_DAEMON_PORT: "3002",
              BB_SERVER_URL: "http://127.0.0.1:3334",
              BB_PROJECT_ID: "p1",
              BB_THREAD_ID: "t1",
              BB_ENVIRONMENT_ID: "env-1",
            },
          }),
        }),
      );

      await runtime.shutdown();
    });
  });

  describe("turn execution and thread commands", () => {
    it("drops replayed completed turn starts before emitting to consumers", async () => {
      const events: ThreadEvent[] = [];
      const stderr: string[] = [];
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          onEvent: (event) => events.push(event),
          onStderr: (line) => stderr.push(line),
        },
        launch: {
          pluginId: "provider-replayed-turn",
          digest: "replayed-turn",
          modulePath: fileURLToPath(
            new URL("./test/bridges/replayed-turn-bridge.ts", import.meta.url),
          ),
        },
      });

      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
      });
      await runtime.runTurn({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: [],
        clientRequestId: "creq_222222223m",
        threadId: "t1",
        input: [promptTextInput({ text: "hello" })],
        options: fullRuntimeOptions,
      });
      await waitForThreadTurnCompleted({
        events,
        runtime,
        threadId: "t1",
      });
      await wait(50);

      expect(
        events.filter((event) => event.type === "turn/started"),
      ).toHaveLength(1);
      expect(stderr.some((line) => line.includes("turn/starts-once"))).toBe(
        true,
      );
      expect(runtime.getActiveTurnId("t1")).toBeNull();
      expect(events.some((event) => event.type === "item/completed")).toBe(
        true,
      );
      await runtime.shutdown();
    });

    it("runs the initial turn when startThread includes input", async () => {
      const events: ThreadEvent[] = [];
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          onEvent: (e) => events.push(e),
        },
      });

      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        clientRequestId: "creq_222222223n",
        input: [promptTextInput({ text: "hello from start" })],
        options: fullRuntimeOptions,
      });
      await waitForThreadTurnCompleted({
        events,
        runtime,
        threadId: "t1",
      });

      expect(events.some((e) => e.type === "thread/identity")).toBe(true);
      expect(events.some((e) => e.type === "turn/started")).toBe(true);
      expect(events.some((e) => e.type === "turn/completed")).toBe(true);
      await runtime.shutdown();
    });

    it("preserves active turn state when the stop request fails", async () => {
      const events: ThreadEvent[] = [];
      const record = createScriptedEchoRequestRecord();
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          onEvent: (event) => events.push(event),
        },
        launch: {
          scripted: {
            failMethods: [
              { method: "thread/stop", message: "stop command failed" },
            ],
          },
        },
      });

      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
      });
      await runtime.runTurn({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: [],
        clientRequestId: "creq_222222223q",
        threadId: "t1",
        input: [promptTextInput({ text: "delay:500" })],
        options: fullRuntimeOptions,
      });
      const { turnId } = await waitForThreadTurnStarted({
        events,
        providerId: "fake",
        runtime,
        threadId: "t1",
      });

      await expect(runtime.stopThread({ threadId: "t1" })).rejects.toThrow(
        /stop command failed/,
      );
      expect(runtime.getActiveTurnId("t1")).toBe(turnId);

      await expect(
        runtime.steerTurn({
          additionalDirectories: [],
          additionalWorkspaceWriteRoots: [],
          clientRequestId: "creq_222222223r",
          threadId: "t1",
          expectedTurnId: turnId,
          input: [promptTextInput({ text: "still active" })],
          options: fullRuntimeOptions,
        }),
      ).resolves.toEqual({ status: "steered" });
      expect(record.last("turn/steer")?.params).toMatchObject({
        threadId: "t1",
        clientRequestId: "creq_222222223r",
      });

      await runtime.shutdown();
    });

    it("resolves waitForActiveTurn and rejects a competing start while active", async () => {
      const events: ThreadEvent[] = [];
      const record = createScriptedEchoRequestRecord();
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          onEvent: (event) => events.push(event),
        },
      });

      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
      });
      expect(runtime.getActiveTurnId("t1")).toBeNull();

      await runtime.runTurn({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: [],
        clientRequestId: "creq_222222223t",
        threadId: "t1",
        input: [promptTextInput({ text: "delay:500" })],
        options: fullRuntimeOptions,
      });
      const pendingTurnId = runtime.waitForActiveTurn("t1", {
        timeoutMs: 5_000,
      });
      const { turnId } = await waitForThreadTurnStarted({
        events,
        providerId: "fake",
        runtime,
        threadId: "t1",
      });

      await expect(pendingTurnId).resolves.toBe(turnId);
      expect(runtime.getActiveTurnId("t1")).toBe(turnId);
      expect(runtime.getLiveThreadIds()).toEqual(["t1"]);
      await expect(
        runtime.runTurn({
          additionalDirectories: [],
          additionalWorkspaceWriteRoots: [],
          clientRequestId: "creq_222222224a",
          threadId: "t1",
          input: [promptTextInput({ text: "competing active turn" })],
          options: fullRuntimeOptions,
        }),
      ).rejects.toThrow(/active or starting/);
      expect(
        recordedMethods(record).filter((method) => method === "turn/start"),
      ).toHaveLength(1);
      await runtime.shutdown();
    });

    it("resolves waitForActiveTurn with null at once when no turn is starting", async () => {
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          onEvent: () => {},
        },
      });

      try {
        await runtime.startThread({
          environmentId: "env-1",
          threadId: "t1",
          projectId: "p1",
          providerId: "fake",
          options: fullRuntimeOptions,
        });
        expect(runtime.hasThread("t1")).toBe(true);

        const startedAt = performance.now();
        await expect(
          runtime.waitForActiveTurn("t1", { timeoutMs: 60_000 }),
        ).resolves.toBeNull();
        expect(performance.now() - startedAt).toBeLessThan(1_000);
      } finally {
        await runtime.shutdown();
      }
    });

    it("waits for a turn whose runTurn call has not reached the provider yet", async () => {
      const events: ThreadEvent[] = [];
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          onEvent: (event) => events.push(event),
        },
      });

      try {
        await runtime.startThread({
          environmentId: "env-1",
          threadId: "t1",
          projectId: "p1",
          providerId: "fake",
          options: fullRuntimeOptions,
        });
        const run = runtime.runTurn({
          additionalDirectories: [],
          additionalWorkspaceWriteRoots: [],
          clientRequestId: "creq_222222224e",
          threadId: "t1",
          input: [promptTextInput({ text: "delay:500" })],
          options: fullRuntimeOptions,
        });
        const awaitedTurnId = runtime.waitForActiveTurn("t1", {
          timeoutMs: 5_000,
        });
        await run;
        const { turnId } = await waitForThreadTurnStarted({
          events,
          providerId: "fake",
          runtime,
          threadId: "t1",
        });

        await expect(awaitedTurnId).resolves.toBe(turnId);
      } finally {
        await runtime.shutdown();
      }
    });

    it("resolves waitForActiveTurn with null once an in-flight operation ends without a turn", async () => {
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          onEvent: () => {},
        },
      });

      try {
        const start = runtime.startThread({
          environmentId: "env-1",
          threadId: "t1",
          projectId: "p1",
          providerId: "fake",
          options: fullRuntimeOptions,
        });
        const startedAt = performance.now();
        const awaitedTurnId = runtime.waitForActiveTurn("t1", {
          timeoutMs: 60_000,
        });
        await start;

        await expect(awaitedTurnId).resolves.toBeNull();
        expect(performance.now() - startedAt).toBeLessThan(5_000);
      } finally {
        await runtime.shutdown();
      }
    });

    it("keeps waiting for the active turn while a turn start is pending", async () => {
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          onEvent: () => {},
        },
        launch: { scripted: { swallowTurnStart: true } },
      });

      try {
        await runtime.startThread({
          environmentId: "env-1",
          threadId: "t1",
          projectId: "p1",
          providerId: "fake",
          options: fullRuntimeOptions,
        });
        await runtime.runTurn({
          additionalDirectories: [],
          additionalWorkspaceWriteRoots: [],
          clientRequestId: "creq_222222224c",
          threadId: "t1",
          input: [promptTextInput({ text: "wait for first event" })],
          options: fullRuntimeOptions,
        });

        const startedAt = performance.now();
        await expect(
          runtime.waitForActiveTurn("t1", { timeoutMs: 300 }),
        ).resolves.toBeNull();
        expect(performance.now() - startedAt).toBeGreaterThanOrEqual(250);
      } finally {
        await runtime.shutdown();
      }
    });

    it("reports pending work and rejects a competing start before the first event", async () => {
      const record = createScriptedEchoRequestRecord();
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          onEvent: () => {},
        },
        launch: { scripted: { swallowTurnStart: true } },
      });

      try {
        await runtime.startThread({
          environmentId: "env-1",
          threadId: "t1",
          projectId: "p1",
          providerId: "fake",
          options: fullRuntimeOptions,
        });
        await runtime.runTurn({
          additionalDirectories: [],
          additionalWorkspaceWriteRoots: [],
          clientRequestId: "creq_222222223u",
          threadId: "t1",
          input: [promptTextInput({ text: "wait for first event" })],
          options: fullRuntimeOptions,
        });

        expect(runtime.getActiveTurnId("t1")).toBeNull();
        expect(runtime.getLiveThreadIds()).toEqual(["t1"]);
        await expect(
          runtime.runTurn({
            additionalDirectories: [],
            additionalWorkspaceWriteRoots: [],
            clientRequestId: "creq_222222224b",
            threadId: "t1",
            input: [promptTextInput({ text: "competing pending turn" })],
            options: fullRuntimeOptions,
          }),
        ).rejects.toThrow(/active or starting/);
        expect(
          recordedMethods(record).filter((method) => method === "turn/start"),
        ).toHaveLength(1);
      } finally {
        await runtime.shutdown();
      }
    });

    it("resolves pending waitForActiveTurn waiters with null when the provider crashes", async () => {
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          onEvent: () => {},
        },
        launch: {
          scripted: { swallowTurnStart: true, exitAfter: "turn/start" },
        },
      });

      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        options: fullRuntimeOptions,
      });
      await runtime.runTurn({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: [],
        clientRequestId: "creq_222222224d",
        threadId: "t1",
        input: [promptTextInput({ text: "never starts" })],
        options: fullRuntimeOptions,
      });
      const pendingTurnId = runtime.waitForActiveTurn("t1", {
        timeoutMs: 30_000,
      });

      await expect(pendingTurnId).resolves.toBeNull();
      expect(runtime.hasThread("t1")).toBe(false);
      expect(runtime.getProviderSession("t1")).toBeNull();
      await runtime.shutdown();
    });

    it("carries changed settings and instructions on steer turns", async () => {
      const record = createScriptedEchoRequestRecord();
      const events: ThreadEvent[] = [];
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          env: record.env,
          onEvent: (event) => events.push(event),
        },
      });

      await runtime.startThread({
        environmentId: "env-1",
        threadId: "t1",
        projectId: "p1",
        providerId: "fake",
        options: { ...fullRuntimeOptions, model: "fake-model" },
        instructions: "Initial instructions",
      });
      await runtime.runTurn({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: [],
        clientRequestId: "creq_222222223w",
        threadId: "t1",
        input: [promptTextInput({ text: "delay:500" })],
        options: { ...fullRuntimeOptions, model: "fake-model" },
        instructions: "Initial instructions",
      });
      const { turnId } = await waitForThreadTurnStarted({
        events,
        providerId: "fake",
        runtime,
        threadId: "t1",
      });
      const methodsBeforeSteer = recordedMethods(record).length;

      await runtime.steerTurn({
        additionalDirectories: [],
        additionalWorkspaceWriteRoots: [],
        clientRequestId: "creq_222222223x",
        threadId: "t1",
        expectedTurnId: turnId,
        input: [promptTextInput({ text: "apply a new setup now" })],
        options: { ...fullRuntimeOptions, model: "fake-model-2" },
        instructions: "Updated instructions",
      });

      expect(recordedMethods(record).slice(methodsBeforeSteer)).toEqual([
        "turn/steer",
      ]);
      expect(record.last("turn/steer")?.params).toMatchObject({
        threadId: "t1",
        expectedTurnId: "turn-1",
        clientRequestId: "creq_222222223x",
        options: {
          instructions: "Updated instructions",
          model: "fake-model-2",
        },
      });
      expect(turnId).not.toBe("turn-1");
      await runtime.shutdown();
    });
  });

  describe("errors", () => {
    it("rejects runTurn for unknown thread", async () => {
      const runtime = createScriptedEchoRuntime({
        runtime: {
          workspacePath: tmpDir,
          onEvent: () => {},
        },
      });

      await expect(
        runtime.runTurn({
          additionalDirectories: [],
          additionalWorkspaceWriteRoots: [],
          clientRequestId: "creq_222222223y",
          threadId: "nonexistent",
          input: [promptTextInput({ text: "hi" })],
          options: fullRuntimeOptions,
        }),
      ).rejects.toThrow('No provider associated with thread "nonexistent"');
      await runtime.shutdown();
    });
  });
});
