import { and, eq } from "drizzle-orm";
import {
  claimQueuedThreadMessageGroup,
  createQueuedThreadMessageId,
  createThreadSection,
  deleteQueuedThreadMessage,
  deleteThreadEventSuffixInTransaction,
  environments,
  events,
  getEnvironment,
  getPreparingEnvironment,
  getQueuedThreadMessage,
  hosts,
  insertEvents,
  listQueuedThreadMessages,
  getThread,
  queuedThreadMessages,
  reorderQueuedThreadMessage,
  setQueuedThreadMessageGroupBoundary,
  setThreadExecutionOverride,
  threads as threadRows,
} from "@bb/db";
import {
  encodeClientTurnRequestIdNumber,
  threadQueuedMessageSchema,
  threadScope,
  threadSchema,
  turnScope,
} from "@bb/domain";
import {
  type TimelineRow,
  sidebarBootstrapResponseSchema,
  threadSectionMutationResponseSchema,
  threadSectionSchema,
  threadConversationOutlineResponseSchema,
  threadQueuedMessageListResponseSchema,
  threadTimelineResponseSchema,
  threadWithIncludesResponseSchema,
  timelineTurnSummaryDetailsResponseSchema,
  uploadedPromptAttachmentSchema,
} from "@bb/server-contract";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/node";
import { renderTemplate } from "@bb/templates";
import { z } from "zod";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  recordStatementExecutionsAsync,
  startStatementRecording,
} from "../helpers/statement-executions.js";
import type { TelemetryService } from "../../src/services/system/telemetry.js";
import {
  reportNextEnvironmentAttachSuccess,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  registerHostRpcResponder,
  type HostRpcHandlerResult,
  EMPTY_WORKSPACE_AGENT_CONTEXT,
} from "../helpers/host-rpc.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedEvent,
  seedHost,
  seedHostSession,
  seedProjectWithSource,
  seedQueuedMessage,
  seedStoredEvent,
  seedThread,
  seedThreadFixture,
  seedThreadIdentity,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import { installFakeEnvironmentProvider } from "../helpers/environment-provider.js";
import { ThreadStorage } from "@get-bb/plugin/thread-panels";
import { installServiceReader } from "../helpers/service-reader.js";
import { withTestHarness, startTestServer } from "../helpers/test-app.js";

const queuedMessageIdResponseSchema = z.object({
  id: z.string(),
});

const threadReadResponseSchema = z.object({
  lastReadAt: z.number().nullable(),
});

const threadEventWaitResponseSchema = z.object({
  seq: z.number(),
  type: z.string(),
});

const clientTurnRequestedDataSchema = z.object({
  initiator: z.string(),
  input: z.array(z.object({ text: z.string(), type: z.literal("text") })),
  senderThreadId: z.string().nullable(),
});

type TimelineTurnRow = Extract<TimelineRow, { kind: "turn" }>;

it("lists only the selected thread storage root while its workspace is provisioning", async () => {
  const server = await startTestServer();
  try {
    const { host, session, thread } = seedThreadFixture(server, {
      environment: { status: "provisioning" },
      thread: { status: "starting" },
    });
    const threadId = thread.id;
    const storageRootPath =
      "/tmp/bb-host-data/" + host.id + "/thread-storage/" + threadId;
    const file = { path: "notes/plan.md", name: "plan.md" };
    const directory = {
      kind: "directory" as const,
      path: "notes",
      name: "notes",
      positions: [0, 1],
      score: 17,
    };
    const responder = registerHostRpcResponder(server, {
      hostId: host.id,
      sessionId: session.id,
      handle: ({ command }) => {
        if (command.type === "host.list_files")
          return { ok: true, result: { files: [file], truncated: true } };
        if (command.type !== "host.list_paths")
          throw Error("Unexpected storage command: " + command.type);
        return {
          ok: true,
          result: {
            paths: [{ ...directory, rootPath: storageRootPath }],
            truncated: false,
          },
        };
      },
    });
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client, refused } = await installServiceReader(
      server,
      "storage-list",
      ThreadStorage,
      (c) => c.files(threadId, {}),
    );
    expect(refused).toContain("active plugin");
    expect(client).not.toHaveProperty("read");
    const sdk = server.pluginService.getApi("storage-list")!.sdk.threads;
    const location = await client.location(threadId);
    expect(location).toEqual({ hostId: host.id, storageRootPath });
    expect(location).toEqual(await sdk.storageLocation({ threadId }));
    const input = { query: "notes", limit: 1 };
    await expect(
      Reflect.apply(client.files, null, [
        threadId,
        { ...input, rootPath: "/elsewhere" },
      ]),
    ).rejects.toThrow();
    await expect(
      client.files(threadId, input, AbortSignal.abort()),
    ).rejects.toThrow();
    expect(responder.requests).toHaveLength(0);
    const listing = await client.files(threadId, input);
    expect(listing).toEqual({
      storageRootPath,
      files: [file],
      truncated: true,
    });
    expect(listing).toEqual(await sdk.storageFiles({ threadId, ...input }));
    const flags = { ...input, includeDirectories: true, includeFiles: false };
    const result = await client.paths(threadId, flags);
    expect(result).toEqual({
      storageRootPath,
      paths: [directory],
      truncated: false,
    });
    expect(result).toEqual(await sdk.storagePaths({ threadId, ...flags }));
    const files = { type: "host.list_files", ...input, path: storageRootPath };
    const paths = {
      type: "host.list_paths",
      ...flags,
      rootPaths: [storageRootPath],
      followRootSymlink: false,
      includeHidden: false,
    };
    expect(responder.requests.map((r) => r.command)).toMatchObject([
      files,
      files,
      paths,
      paths,
    ]);
    await server.pluginService.setEnabled("storage-list", false);
    expect(() => client.location(threadId)).toThrow();
  } finally {
    vi.unstubAllGlobals();
    await server.close();
  }
});

describe("public thread data routes", () => {
  it("manages sections through the canonical public route lifecycle", async () => {
    await withTestHarness(async (harness) => {
      const initialList = await harness.app.request("/api/v1/thread-sections");
      expect(initialList.status).toBe(200);
      expect(await readJson(initialList)).toEqual([]);

      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        title: "Release checklist",
      });

      const createResponse = await harness.app.request(
        "/api/v1/thread-sections",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: " Release QA " }),
        },
      );
      expect(createResponse.status).toBe(201);
      const section = threadSectionSchema.parse(await readJson(createResponse));
      expect(section.name).toBe("Release QA");

      const duplicateResponse = await harness.app.request(
        "/api/v1/thread-sections",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Release QA" }),
        },
      );
      expect(duplicateResponse.status).toBe(409);
      await expect(readJson(duplicateResponse)).resolves.toMatchObject({
        code: "section_name_conflict",
      });

      const assignResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sectionId: section.id }),
        },
      );
      expect(assignResponse.status).toBe(200);

      const renameResponse = await harness.app.request(
        "/api/v1/thread-sections",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: section.id, name: "Ship room" }),
        },
      );
      expect(renameResponse.status).toBe(200);
      expect(
        threadSectionMutationResponseSchema.parse(
          await readJson(renameResponse),
        ),
      ).toEqual({
        id: section.id,
        name: "Ship room",
        updatedThreadCount: 0,
      });

      const bootstrapResponse = await harness.app.request(
        "/api/v1/sidebar-bootstrap",
      );
      expect(bootstrapResponse.status).toBe(200);
      const bootstrap = sidebarBootstrapResponseSchema.parse(
        await readJson(bootstrapResponse),
      );
      expect(bootstrap.sections).toContainEqual(
        expect.objectContaining({ id: section.id, name: "Ship room" }),
      );
      const listResponse = await harness.app.request("/api/v1/thread-sections");
      expect(listResponse.status).toBe(200);
      expect(await readJson(listResponse)).toEqual(bootstrap.sections);

      const deleteResponse = await harness.app.request(
        "/api/v1/thread-sections",
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: section.id }),
        },
      );
      expect(deleteResponse.status).toBe(200);
      expect(
        threadSectionMutationResponseSchema.parse(
          await readJson(deleteResponse),
        ),
      ).toEqual({
        id: section.id,
        name: "Ship room",
        updatedThreadCount: 1,
      });
      expect(getThread(harness.db, thread.id)?.sectionId).toBeNull();
      const emptyList = await harness.app.request("/api/v1/thread-sections");
      expect(await readJson(emptyList)).toEqual([]);

      const missingResponse = await harness.app.request(
        "/api/v1/thread-sections",
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: section.id }),
        },
      );
      expect(missingResponse.status).toBe(404);
      await expect(readJson(missingResponse)).resolves.toMatchObject({
        code: "section_not_found",
      });
    });
  });

  it("rejects contradictory section and unsectioned thread list filters", async () => {
    await withTestHarness(async (harness) => {
      const response = await harness.app.request(
        "/api/v1/threads?sectionId=sec_work&unsectioned=true",
      );

      expect(response.status).toBe(400);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "invalid_request",
        message: "sectionId and unsectioned cannot be used together",
      });
    });
  });

  it("updates visibility and requires includeHidden to list hidden threads", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        title: "Visibility candidate",
      });

      const updateResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ visibility: "hidden" }),
        },
      );
      expect(updateResponse.status).toBe(200);
      await expect(readJson(updateResponse)).resolves.toMatchObject({
        id: thread.id,
        visibility: "hidden",
      });

      const defaultListResponse = await harness.app.request(
        `/api/v1/threads?projectId=${project.id}`,
      );
      expect(defaultListResponse.status).toBe(200);
      const defaultList = z
        .array(threadSchema)
        .parse(await readJson(defaultListResponse));
      expect(defaultList.map((candidate) => candidate.id)).not.toContain(
        thread.id,
      );

      const hiddenListResponse = await harness.app.request(
        `/api/v1/threads?projectId=${project.id}&includeHidden=true`,
      );
      expect(hiddenListResponse.status).toBe(200);
      const hiddenList = z
        .array(threadSchema)
        .parse(await readJson(hiddenListResponse));
      expect(hiddenList).toContainEqual(
        expect.objectContaining({ id: thread.id, visibility: "hidden" }),
      );
    });
  });

  it("lists only the threads on one environment", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        path: "/tmp/thread-list-env",
        projectId: project.id,
      });
      const other = seedEnvironment(harness.deps, {
        hostId: host.id,
        path: "/tmp/thread-list-env-other",
        projectId: project.id,
      });
      const onEnvironment = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        title: "On the environment",
      });
      seedThread(harness.deps, {
        environmentId: other.id,
        projectId: project.id,
        title: "Somewhere else",
      });
      seedThread(harness.deps, {
        projectId: project.id,
        title: "No environment yet",
      });

      const response = await harness.app.request(
        `/api/v1/threads?environmentId=${environment.id}`,
      );
      expect(response.status).toBe(200);
      const listed = z.array(threadSchema).parse(await readJson(response));
      expect(listed.map((thread) => thread.id)).toEqual([onEnvironment.id]);
    });
  });

  it("lists only the unarchived threads whose environment is on one machine", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const other = seedHost(harness.deps, {
        id: "host_other",
        name: "Other",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const first = seedEnvironment(harness.deps, {
        hostId: host.id,
        path: "/tmp/thread-list-host-a",
        projectId: project.id,
      });
      const second = seedEnvironment(harness.deps, {
        hostId: host.id,
        path: "/tmp/thread-list-host-b",
        projectId: project.id,
      });
      const elsewhere = seedEnvironment(harness.deps, {
        hostId: other.id,
        path: "/tmp/thread-list-host-other",
        projectId: project.id,
      });
      const onFirst = seedThread(harness.deps, {
        environmentId: first.id,
        projectId: project.id,
      });
      const onSecond = seedThread(harness.deps, {
        environmentId: second.id,
        projectId: project.id,
      });
      const archived = seedThread(harness.deps, {
        environmentId: second.id,
        projectId: project.id,
      });
      harness.db
        .update(threadRows)
        .set({ archivedAt: 1 })
        .where(eq(threadRows.id, archived.id))
        .run();
      seedThread(harness.deps, {
        environmentId: elsewhere.id,
        projectId: project.id,
      });
      seedThread(harness.deps, { projectId: project.id });

      const response = await harness.app.request(
        `/api/v1/threads?hostId=${host.id}&archived=false`,
      );
      expect(response.status).toBe(200);
      const listed = z.array(threadSchema).parse(await readJson(response));
      expect(listed.map((thread) => thread.id).sort()).toEqual(
        [onFirst.id, onSecond.id].sort(),
      );
    });
  });

  it("lists only the requested thread IDs, treats an empty list as no threads and caps the list", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const first = seedThread(harness.deps, { projectId: project.id });
      const second = seedThread(harness.deps, { projectId: project.id });
      seedThread(harness.deps, { projectId: project.id });
      const list = async (threadIds: string) => {
        const response = await harness.app.request(
          `/api/v1/threads?threadIds=${threadIds}`,
        );
        expect(response.status).toBe(200);
        return z
          .array(threadSchema)
          .parse(await readJson(response))
          .map((thread) => thread.id)
          .sort();
      };

      await expect(
        list(`${first.id},thr_unknown,${second.id}`),
      ).resolves.toEqual([first.id, second.id].sort());
      await expect(list("")).resolves.toEqual([]);
      const tooMany = await harness.app.request(
        `/api/v1/threads?threadIds=${Array.from({ length: 201 }, (_, index) => `thr_${index}`).join(",")}`,
      );
      expect(tooMany.status).toBe(400);
      const blank = await harness.app.request(
        `/api/v1/threads?threadIds=${first.id},,${second.id}`,
      );
      expect(blank.status).toBe(400);
    });
  });

  it("allows creating or assigning a hidden thread in a section", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const sectionResult = createThreadSection(harness.db, harness.deps.hub, {
        name: "Work",
      });
      if (sectionResult.status !== "created") {
        throw new Error("Expected section fixture to be created");
      }

      const createResponse = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          origin: "sdk",
          projectId: project.id,
          providerId: "codex",
          input: [{ type: "text", text: "Background work" }],
          visibility: "hidden",
          sectionId: sectionResult.section.id,
          environment: {
            type: "host",
            hostId: host.id,
            workspace: { type: "unmanaged", path: null },
          },
        }),
      });
      expect(createResponse.status).toBe(201);
      const createdThread = threadSchema.parse(await readJson(createResponse));
      expect(createdThread.sectionId).toBe(sectionResult.section.id);
      expect(createdThread.visibility).toBe("hidden");

      const hiddenThread = seedThread(harness.deps, {
        projectId: project.id,
        visibility: "hidden",
      });

      const response = await harness.app.request(
        `/api/v1/threads/${hiddenThread.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sectionId: sectionResult.section.id }),
        },
      );

      expect(response.status).toBe(200);
      const updatedThread = threadSchema.parse(await readJson(response));
      expect(updatedThread.sectionId).toBe(sectionResult.section.id);
      expect(getThread(harness.db, hiddenThread.id)?.sectionId).toBe(
        sectionResult.section.id,
      );
    });
  });

  it("embeds thread environment and host snapshots when requested", async () => {
    await withTestHarness(async (harness) => {
      const { host, environment, thread } = seedThreadFixture(harness, {
        session: {
          id: "host-thread-include",
        },
      });

      const leanResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}`,
      );
      expect(leanResponse.status).toBe(200);
      const leanThread = await readJson(leanResponse);
      expect(leanThread).not.toHaveProperty("environment");
      expect(leanThread).not.toHaveProperty("host");
      expect(leanThread).not.toHaveProperty("environmentHostName");

      const includeResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}?include=environment,host`,
      );
      expect(includeResponse.status).toBe(200);
      const includedThread = threadWithIncludesResponseSchema.parse(
        await readJson(includeResponse),
      );

      expect(includedThread.environment?.id).toBe(environment.id);
      expect(includedThread.host?.id).toBe(host.id);
      expect(includedThread.host?.status).toBe("connected");
      expect(includedThread.environmentHostName).toBe(host.name);
    });
  });

  it("retains a removed machine name for thread history without exposing an active host", async () => {
    await withTestHarness(async (harness) => {
      const { host, environment, thread } = seedThreadFixture(harness, {
        session: { id: "host-thread-removed-name" },
      });
      harness.deps.db
        .update(hosts)
        .set({ destroyedAt: Date.now() })
        .where(eq(hosts.id, host.id))
        .run();

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}?include=environment,host`,
      );
      expect(response.status).toBe(200);
      const includedThread = threadWithIncludesResponseSchema.parse(
        await readJson(response),
      );
      expect(includedThread.environment?.id).toBe(environment.id);
      expect(includedThread.environment?.hostLifecycle).toBe("removed");
      expect(includedThread.host).toBeNull();
      expect(includedThread.environmentHostName).toBe(host.name);
    });
  });

  it("returns null thread includes when relations are absent or unresolved", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-thread-null-include",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const threadWithoutEnvironment = seedThread(harness.deps, {
        environmentId: null,
        projectId: project.id,
      });
      const threadWithMissingHost = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
      });
      harness.deps.db.delete(hosts).where(eq(hosts.id, host.id)).run();

      const noEnvironmentResponse = await harness.app.request(
        `/api/v1/threads/${threadWithoutEnvironment.id}?include=environment,host`,
      );
      expect(noEnvironmentResponse.status).toBe(200);
      const noEnvironmentThread = threadWithIncludesResponseSchema.parse(
        await readJson(noEnvironmentResponse),
      );
      expect(noEnvironmentThread.environment).toBeNull();
      expect(noEnvironmentThread.host).toBeNull();
      expect(noEnvironmentThread.environmentHostName).toBeNull();

      const missingHostResponse = await harness.app.request(
        `/api/v1/threads/${threadWithMissingHost.id}?include=host`,
      );
      expect(missingHostResponse.status).toBe(200);
      const missingHostThread = threadWithIncludesResponseSchema.parse(
        await readJson(missingHostResponse),
      );
      expect(missingHostThread).not.toHaveProperty("environment");
      expect(missingHostThread.host).toBeNull();
      expect(missingHostThread.environmentHostName).toBeNull();
    });
  });

  it("rejects invalid thread include values", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}?include=environment,timeline`,
      );
      expect(response.status).toBe(400);
    });
  });

  it("returns a timeline when a stored history holds a duplicate turn/started from a daemon replay", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);
      const eventBase = {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-retried",
        scope: turnScope("turn-retried"),
      };

      seedEvent(harness.deps, {
        ...eventBase,
        sequence: 1,
        type: "turn/started",
        data: {},
      });
      seedEvent(harness.deps, {
        ...eventBase,
        sequence: 2,
        type: "turn/started",
        data: {},
      });
      seedEvent(harness.deps, {
        ...eventBase,
        sequence: 3,
        type: "item/completed",
        data: {
          item: {
            type: "toolCall",
            id: "tool-call-retried",
            tool: "read",
            status: "completed",
            result: "ok",
          },
        },
      });
      seedEvent(harness.deps, {
        ...eventBase,
        sequence: 4,
        type: "turn/completed",
        data: { status: "completed" },
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );

      expect(response.status).toBe(200);
      const timeline = threadTimelineResponseSchema.parse(
        await readJson(response),
      );
      expect(timeline.rows.filter((row) => row.kind === "turn")).toHaveLength(
        1,
      );
    });
  });

  it("returns the full conversation outline beyond the paginated timeline window", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);

      const seedMessageTurn = (args: {
        requestId: number;
        startSequence: number;
        text: string;
        turnId: string;
      }) => {
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          sequence: args.startSequence,
          type: "client/turn/requested",
          scope: threadScope(),
          data: {
            direction: "outbound",
            requestId: encodeClientTurnRequestIdNumber({
              value: args.requestId,
            }),
            input: [{ type: "text", text: args.text }],
            target: { kind: "new-turn" },
            execution: {
              model: "gpt-5",
              reasoningLevel: "medium",
              permissionMode: "full",
              serviceTier: "default",
              source: "client/turn/requested",
            },
            initiator: "user",
            senderThreadId: null,
            request: { method: "turn/start", params: {} },
            source: "tell",
          },
        });
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId: "provider-thread-1",
          scope: turnScope(args.turnId),
          sequence: args.startSequence + 1,
          type: "turn/started",
          data: {},
        });
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId: "provider-thread-1",
          scope: turnScope(args.turnId),
          sequence: args.startSequence + 2,
          type: "item/completed",
          data: {
            item: {
              type: "agentMessage",
              id: `${args.turnId}-assistant`,
              text: `${args.text} — answered.`,
            },
          },
        });
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId: "provider-thread-1",
          scope: turnScope(args.turnId),
          sequence: args.startSequence + 3,
          type: "turn/completed",
          data: { status: "completed" },
        });
      };

      seedMessageTurn({
        requestId: 101,
        startSequence: 1,
        text: "First question",
        turnId: "turn-1",
      });
      seedMessageTurn({
        requestId: 102,
        startSequence: 5,
        text: "Second question",
        turnId: "turn-2",
      });
      seedMessageTurn({
        requestId: 103,
        startSequence: 9,
        text: "Third question",
        turnId: "turn-3",
      });

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline?segmentLimit=1`,
      );
      expect(timelineResponse.status).toBe(200);
      const timeline = threadTimelineResponseSchema.parse(
        await readJson(timelineResponse),
      );
      expect(timeline.timelinePage.olderCursor).not.toBeNull();
      const windowedConversationIds = timeline.rows
        .filter((row) => row.kind === "conversation")
        .map((row) => row.id);

      const outlineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/conversation-outline`,
      );
      expect(outlineResponse.status).toBe(200);
      const outline = threadConversationOutlineResponseSchema.parse(
        await readJson(outlineResponse),
      );

      expect(outline.items.filter((item) => item.role === "user")).toHaveLength(
        3,
      );
      expect(
        outline.items.filter((item) => item.role === "assistant"),
      ).toHaveLength(3);
      expect(outline.items.length).toBeGreaterThan(
        windowedConversationIds.length,
      );
      expect(outline.maxSeq).toBe(12);
      expect(outline.items.map((item) => item.preview)).toEqual([
        "First question",
        "First question — answered.",
        "Second question",
        "Second question — answered.",
        "Third question",
        "Third question — answered.",
      ]);
      for (const role of ["user", "assistant"] as const) {
        const roleResponse = await harness.app.request(
          `/api/v1/threads/${thread.id}/conversation-outline?role=${role}`,
        );
        expect(roleResponse.status).toBe(200);
        expect(
          threadConversationOutlineResponseSchema.parse(
            await readJson(roleResponse),
          ),
        ).toEqual({
          items: outline.items.filter((item) => item.role === role),
          maxSeq: outline.maxSeq,
        });
      }

      const outlineIds = new Set(outline.items.map((item) => item.id));
      for (const id of windowedConversationIds) {
        expect(outlineIds.has(id)).toBe(true);
      }
    });
  });

  it("reuses the conversation outline across timeline-only events", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "system/manager/user_message",
        scope: threadScope(),
        data: { text: "Visible response" },
      });
      const recording = startStatementRecording(harness.db.$client);
      onTestFinished(() => recording.stop());
      const countFullOutlineQueries = () =>
        recording.executions.filter(
          ({ sql }) =>
            sql.includes('"created_at"') &&
            sql.includes('"data"') &&
            sql.includes("union all"),
        ).length;

      const firstResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/conversation-outline`,
      );
      expect(firstResponse.status).toBe(200);
      const first = threadConversationOutlineResponseSchema.parse(
        await readJson(firstResponse),
      );
      expect(first.maxSeq).toBe(1);
      expect(countFullOutlineQueries()).toBe(1);

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        sequence: 2,
        type: "item/completed",
        scope: turnScope("turn-1"),
        data: {
          item: {
            id: "command-1",
            type: "commandExecution",
            command: "pwd",
            cwd: "/tmp/test",
            status: "completed",
            approvalStatus: null,
            aggregatedOutput: "/tmp/test",
            exitCode: 0,
          },
        },
      });

      const cachedResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/conversation-outline`,
      );
      expect(cachedResponse.status).toBe(200);
      const cached = threadConversationOutlineResponseSchema.parse(
        await readJson(cachedResponse),
      );
      expect(cached).toEqual({ items: first.items, maxSeq: 2 });
      expect(countFullOutlineQueries()).toBe(1);

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 3,
        type: "system/manager/user_message",
        scope: threadScope(),
        data: { text: "New visible response" },
      });

      const changedResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/conversation-outline`,
      );
      expect(changedResponse.status).toBe(200);
      const changed = threadConversationOutlineResponseSchema.parse(
        await readJson(changedResponse),
      );
      expect(changed.maxSeq).toBe(3);
      expect(changed.items.map((item) => item.preview)).toEqual([
        "Visible response",
        "New visible response",
      ]);
      expect(countFullOutlineQueries()).toBe(2);
      harness.db.transaction((tx) =>
        deleteThreadEventSuffixInTransaction(tx, {
          threadId: thread.id,
          cutoffSequence: 3,
          oldMaxSequence: 3,
        }),
      );
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 3,
        type: "system/manager/user_message",
        scope: threadScope(),
        data: { text: "Replacement response" },
      });
      const rewrittenResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/conversation-outline`,
      );
      expect(rewrittenResponse.status).toBe(200);
      const rewritten = threadConversationOutlineResponseSchema.parse(
        await readJson(rewrittenResponse),
      );
      expect(rewritten.maxSeq).toBe(3);
      expect(rewritten.items.map((item) => item.preview)).toEqual([
        "Visible response",
        "Replacement response",
      ]);
      expect(countFullOutlineQueries()).toBe(3);
    });
  });

  it("keeps another thread's outline cached while one thread advances", async () => {
    await withTestHarness(async (harness) => {
      const stable = seedThreadFixture(harness);
      const changing = seedThreadFixture(harness);
      const stableUrl = `/api/v1/threads/${stable.thread.id}/conversation-outline`;
      const changingUrl = `/api/v1/threads/${changing.thread.id}/conversation-outline`;
      expect((await harness.app.request(stableUrl)).status).toBe(200);

      for (let sequence = 1; sequence <= 130; sequence++) {
        seedEvent(harness.deps, {
          threadId: changing.thread.id,
          environmentId: changing.environment.id,
          sequence,
          type: "system/manager/user_message",
          scope: threadScope(),
          data: { text: `Message ${sequence}` },
        });
        const response = await harness.app.request(changingUrl);
        expect(response.status).toBe(200);
        const outline = threadConversationOutlineResponseSchema.parse(
          await readJson(response),
        );
        expect(outline.maxSeq).toBe(sequence);
        expect(outline.items.at(-1)?.preview).toBe(`Message ${sequence}`);
      }

      const executions = await recordStatementExecutionsAsync(
        harness.db.$client,
        async () => {
          const response = await harness.app.request(stableUrl);
          expect(response.status).toBe(200);
          expect(
            threadConversationOutlineResponseSchema.parse(
              await readJson(response),
            ),
          ).toEqual({ items: [], maxSeq: 0 });
        },
      );
      const storedOutlineReads = executions.filter(({ sql }) =>
        sql.startsWith('select "items_json", "projection_key"'),
      );
      expect(storedOutlineReads).toHaveLength(0);
    });
  });

  it("summarizes attachment-only messages in the conversation outline", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 501 }),
          input: [
            { type: "text", text: "" },
            {
              type: "localFile",
              path: "/tmp/secret-attachment-project/report.pdf",
              name: "report.pdf",
              sizeBytes: 12,
            },
          ],
          target: { kind: "new-turn" },
          execution: {
            model: "gpt-5",
            reasoningLevel: "medium",
            permissionMode: "full",
            serviceTier: "default",
            source: "client/turn/requested",
          },
          initiator: "user",
          senderThreadId: null,
          request: { method: "turn/start", params: {} },
          source: "tell",
        },
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/conversation-outline`,
      );
      expect(response.status).toBe(200);
      const outline = threadConversationOutlineResponseSchema.parse(
        await readJson(response),
      );
      const userItem = outline.items.find((item) => item.role === "user");
      expect(userItem).toBeDefined();
      expect(userItem?.preview).toBe("");
      expect(userItem?.attachmentSummary).toEqual({
        imageCount: 0,
        fileCount: 1,
      });
      expect(JSON.stringify(outline)).not.toContain("report.pdf");
    });
  });

  it("uses uploaded project attachments for localFile prompt input and timeline metadata", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-uploaded-local-file",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/uploaded-local-file-project",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/uploaded-local-file-project",
      });
      const formData = new FormData();
      formData.set(
        "file",
        new File(["alpha\n"], "alpha.txt", { type: "text/plain" }),
      );

      const uploadResponse = await harness.app.request(
        `/api/v1/projects/${project.id}/attachments`,
        {
          method: "POST",
          body: formData,
        },
      );
      expect(uploadResponse.status).toBe(201);
      const uploaded = uploadedPromptAttachmentSchema.parse(
        await readJson(uploadResponse),
      );
      if (uploaded.type !== "localFile") {
        throw new Error("Expected text upload to produce localFile attachment");
      }

      const promptText = "Review @alpha.txt";
      const mentionText = "@alpha.txt";
      const mentionStart = promptText.indexOf(mentionText);
      const mentionEnd = mentionStart + mentionText.length;
      const mention = {
        start: mentionStart,
        end: mentionEnd,
        resource: {
          kind: "path",
          source: "workspace",
          entryKind: "file",
          path: "alpha.txt",
          label: "alpha.txt",
        },
      };
      const attachmentInput = {
        type: "localFile",
        path: uploaded.path,
        name: uploaded.name,
        sizeBytes: uploaded.sizeBytes,
        ...(uploaded.mimeType ? { mimeType: uploaded.mimeType } : {}),
      };

      const createThreadResponse = await harness.app.request(
        "/api/v1/threads",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            origin: "app",
            projectId: project.id,
            providerId: "codex",
            model: "gpt-5",
            input: [
              { type: "text", text: promptText, mentions: [mention] },
              attachmentInput,
            ],
            environment: {
              type: "reuse",
              environmentId: environment.id,
            },
          }),
        },
      );

      expect(createThreadResponse.status).toBe(201);
      const createdThread = threadSchema.parse(
        await readJson(createThreadResponse),
      );
      const queuedStart = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" &&
          command.threadId === createdThread.id,
      );
      if (queuedStart.command.type !== "thread.start") {
        throw new Error("Expected queued thread.start command");
      }
      expect(queuedStart.command.input).toEqual([
        { type: "text", text: promptText, mentions: [mention] },
        attachmentInput,
      ]);

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${createdThread.id}/timeline`,
      );
      expect(timelineResponse.status).toBe(200);
      const timeline = threadTimelineResponseSchema.parse(
        await readJson(timelineResponse),
      );
      const userRow = timeline.rows.find(
        (row) => row.kind === "conversation" && row.role === "user",
      );
      if (
        !userRow ||
        userRow.kind !== "conversation" ||
        userRow.role !== "user"
      ) {
        throw new Error("Expected user conversation timeline row");
      }
      expect(userRow.text).toBe(promptText);
      expect(userRow.mentions).toEqual([mention]);
      expect(userRow.attachments).toEqual({
        webImages: 0,
        localImages: 0,
        localFiles: 1,
        imageUrls: [],
        localImagePaths: [],
        localFilePaths: [uploaded.path],
        localFileDetails: [
          {
            path: uploaded.path,
            name: uploaded.name,
            sizeBytes: uploaded.sizeBytes,
          },
        ],
      });
    });
  });

  it("rejects bare relative localFile prompt paths that were not uploaded", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-missing-local-file-token",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/missing-local-file-token-project",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/missing-local-file-token-project",
      });

      const response = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          origin: "app",
          projectId: project.id,
          providerId: "codex",
          model: "gpt-5",
          input: [
            { type: "text", text: "Review @alpha.txt", mentions: [] },
            { type: "localFile", path: "alpha.txt" },
          ],
          environment: {
            type: "reuse",
            environmentId: environment.id,
          },
        }),
      });

      expect(response.status).toBe(400);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining(
          "relative workspace file paths are not valid attachment references",
        ),
      });
      expect(
        harness.db
          .select({ id: events.id })
          .from(events)
          .where(eq(events.type, "client/turn/requested"))
          .all(),
      ).toHaveLength(0);
    });
  });

  it("hydrates timeline turn-summary details from the summary row identity and range", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
        sequence: 1,
        type: "turn/started",
        data: {},
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
        sequence: 2,
        type: "item/completed",
        data: {
          item: {
            type: "toolCall",
            id: "tool-1",
            tool: "exec_command",
            arguments: { cmd: "pnpm test" },
            status: "completed",
          },
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
        sequence: 3,
        type: "item/completed",
        data: {
          item: {
            type: "agentMessage",
            id: "assistant-1",
            text: "Done.",
          },
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
        sequence: 4,
        type: "turn/completed",
        data: {
          status: "completed",
        },
      });

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );
      expect(timelineResponse.status).toBe(200);
      const timeline = threadTimelineResponseSchema.parse(
        await readJson(timelineResponse),
      );
      const turnRow = timeline.rows.find(
        (row): row is TimelineTurnRow => row.kind === "turn",
      );
      expect(turnRow).toBeDefined();
      if (!turnRow) {
        throw new Error("Expected a turn row");
      }
      expect(turnRow.children).toBeNull();

      const toolDetailsResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline/turn-summary-details?turnId=${turnRow.turnId}&sourceSeqStart=${turnRow.sourceSeqStart}&sourceSeqEnd=${turnRow.sourceSeqEnd}`,
      );
      expect(toolDetailsResponse.status).toBe(200);
      const toolDetails = timelineTurnSummaryDetailsResponseSchema.parse(
        await readJson(toolDetailsResponse),
      );

      expect(toolDetails.rows.map((row) => row.kind)).toEqual(["work"]);
      expect(toolDetails.rows[0]?.kind).toBe("work");
      const detailRow = toolDetails.rows[0];
      if (detailRow?.kind === "work" && detailRow.workKind === "tool") {
        expect(detailRow.workKind).toBe("tool");
        expect(detailRow.callId).toBe("tool-1");
      }
    });
  });

  it("hydrates turn-summary workflow details with late background task completion", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);
      const taskData = (
        status: "pending" | "completed",
        taskStatus: "running" | "completed",
      ) => ({
        item: {
          type: "backgroundTask" as const,
          id: "task:wf-1",
          taskType: "local_workflow",
          description: "fixture workflow",
          status,
          taskStatus,
          skipTranscript: false,
          foreground: false,
          workflowName: "fixture-mini",
          ...(status === "completed" ? { summary: "done" } : {}),
        },
      });

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
        sequence: 1,
        type: "turn/started",
        data: {},
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
        sequence: 2,
        type: "item/started",
        data: taskData("pending", "running"),
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
        sequence: 3,
        type: "item/completed",
        data: {
          item: {
            type: "agentMessage",
            id: "assistant-1",
            text: "Workflow launched.",
          },
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
        sequence: 4,
        type: "turn/completed",
        data: {
          status: "completed",
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: threadScope(),
        sequence: 5,
        type: "item/backgroundTask/completed",
        data: taskData("completed", "completed"),
      });

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );
      expect(timelineResponse.status).toBe(200);
      const timeline = threadTimelineResponseSchema.parse(
        await readJson(timelineResponse),
      );
      const turnRow = timeline.rows.find(
        (row): row is TimelineTurnRow => row.kind === "turn",
      );
      expect(turnRow).toBeDefined();
      if (!turnRow) {
        throw new Error("Expected a turn row");
      }

      const detailsResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline/turn-summary-details?turnId=${turnRow.turnId}&sourceSeqStart=${turnRow.sourceSeqStart}&sourceSeqEnd=${turnRow.sourceSeqEnd}`,
      );
      expect(detailsResponse.status).toBe(200);
      const details = timelineTurnSummaryDetailsResponseSchema.parse(
        await readJson(detailsResponse),
      );
      const workflowRow = details.rows.find(
        (row) =>
          row.kind === "work" &&
          row.workKind === "workflow" &&
          row.itemId === "task:wf-1",
      );
      expect(workflowRow).toBeDefined();
      if (
        !workflowRow ||
        workflowRow.kind !== "work" ||
        workflowRow.workKind !== "workflow"
      ) {
        throw new Error("Expected a workflow detail row");
      }

      expect(workflowRow.status).toBe("completed");
      expect(workflowRow.taskStatus).toBe("completed");
      expect(workflowRow.summary).toBe("done");
      expect(workflowRow.completedAt).not.toBeNull();
    });
  });

  it("hydrates a summary whose range reaches turn completion", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);
      const base = {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
      };
      seedEvent(harness.deps, {
        ...base,
        sequence: 1,
        type: "turn/started",
        data: {},
      });
      seedEvent(harness.deps, {
        ...base,
        sequence: 2,
        type: "item/started",
        data: {
          item: { type: "reasoning", id: "orphan", summary: [], content: [] },
        },
      });
      seedEvent(harness.deps, {
        ...base,
        sequence: 3,
        type: "item/reasoning/textDelta",
        data: { itemId: "orphan", delta: "Thinking" },
      });
      seedEvent(harness.deps, {
        ...base,
        sequence: 4,
        type: "item/completed",
        data: {
          item: { type: "agentMessage", id: "intermediate", text: "Checking." },
        },
      });
      seedEvent(harness.deps, {
        ...base,
        sequence: 5,
        type: "item/completed",
        data: { item: { type: "agentMessage", id: "final", text: "Done." } },
      });
      seedEvent(harness.deps, {
        ...base,
        sequence: 6,
        type: "turn/completed",
        data: { status: "completed" },
      });

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );
      expect(timelineResponse.status).toBe(200);
      const timeline = threadTimelineResponseSchema.parse(
        await readJson(timelineResponse),
      );
      const turnRow = timeline.rows.find(
        (row): row is TimelineTurnRow => row.kind === "turn",
      );
      expect(turnRow).toMatchObject({
        sourceSeqStart: 2,
        sourceSeqEnd: 6,
      });
      if (!turnRow) throw new Error("Expected a turn row");

      const detailsResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline/turn-summary-details?turnId=${turnRow.turnId}&sourceSeqStart=${turnRow.sourceSeqStart}&sourceSeqEnd=${turnRow.sourceSeqEnd}`,
      );
      expect(detailsResponse.status).toBe(200);
      const details = timelineTurnSummaryDetailsResponseSchema.parse(
        await readJson(detailsResponse),
      );
      expect(details.rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "system",
            operationKind: "reasoning",
            sourceSeqStart: 2,
            sourceSeqEnd: 6,
          }),
        ]),
      );
    });
  });

  it("returns active background task state when the task started outside the latest window", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);
      const requestData = (requestId: number, text: string) => ({
        direction: "outbound" as const,
        requestId: encodeClientTurnRequestIdNumber({ value: requestId }),
        input: [{ type: "text" as const, text }],
        target: { kind: "new-turn" as const },
        execution: {
          model: "gpt-5",
          reasoningLevel: "medium",
          permissionMode: "full" as const,
          serviceTier: "default",
          source: "client/turn/requested" as const,
        },
        initiator: "user" as const,
        senderThreadId: null,
        request: {
          method: "turn/start" as const,
          params: {},
        },
        source: "tell" as const,
      });
      const taskData = (args: {
        itemId: string;
        taskType: string;
        description: string;
      }) => ({
        item: {
          type: "backgroundTask" as const,
          id: args.itemId,
          taskType: args.taskType,
          description: args.description,
          status: "pending" as const,
          taskStatus: "running" as const,
          skipTranscript: false,
          foreground: false,
          ...(args.taskType === "local_workflow"
            ? { workflowName: "fixture-mini" }
            : {}),
        },
      });
      const providerThreadId = "provider-thread-1";
      const seedClientRequest = (
        sequence: number,
        requestId: number,
        text: string,
      ) => {
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          sequence,
          type: "client/turn/requested",
          scope: threadScope(),
          data: requestData(requestId, text),
        });
      };
      const seedCompletedMessageTurn = (args: {
        requestId: number;
        requestSequence: number;
        text: string;
        turnId: string;
      }) => {
        seedClientRequest(args.requestSequence, args.requestId, args.text);
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId,
          sequence: args.requestSequence + 1,
          type: "turn/started",
          scope: turnScope(args.turnId),
          data: {},
        });
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId,
          sequence: args.requestSequence + 2,
          type: "item/completed",
          scope: turnScope(args.turnId),
          data: {
            item: {
              type: "agentMessage",
              id: `${args.turnId}-assistant`,
              text: `${args.text} done.`,
            },
          },
        });
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId,
          sequence: args.requestSequence + 3,
          type: "turn/completed",
          scope: turnScope(args.turnId),
          data: { status: "completed" },
        });
      };
      const activeTasks = [
        {
          itemId: "task:wf-open",
          taskType: "local_workflow",
          description: "fixture workflow",
        },
        {
          itemId: "task:cmd-open",
          taskType: "local_bash",
          description: "sleep 30",
        },
      ] as const;

      seedClientRequest(1, 101, "Start background work");
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId,
        sequence: 2,
        type: "turn/started",
        scope: turnScope("turn-1"),
        data: {},
      });
      for (const [index, task] of activeTasks.entries()) {
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId,
          sequence: 3 + index,
          type: "item/started",
          scope: turnScope("turn-1"),
          data: taskData(task),
        });
        seedEvent(harness.deps, {
          threadId: thread.id,
          environmentId: environment.id,
          providerThreadId,
          sequence: 5 + index,
          type: "item/backgroundTask/progress",
          scope: threadScope(),
          data: taskData(task),
        });
      }
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId,
        sequence: 7,
        type: "turn/completed",
        scope: turnScope("turn-1"),
        data: { status: "completed" },
      });
      seedCompletedMessageTurn({
        requestId: 202,
        requestSequence: 10,
        text: "Middle turn",
        turnId: "turn-2",
      });
      seedCompletedMessageTurn({
        requestId: 303,
        requestSequence: 20,
        text: "Latest turn",
        turnId: "turn-3",
      });

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline?segmentLimit=1`,
      );
      expect(timelineResponse.status).toBe(200);
      const timeline = threadTimelineResponseSchema.parse(
        await readJson(timelineResponse),
      );

      expect(timeline.activeWorkflows[0]).toMatchObject({
        itemId: "task:wf-open",
        status: "pending",
        taskStatus: "running",
      });
      expect(timeline.activeBackgroundCommands).toHaveLength(1);
      expect(timeline.activeBackgroundCommands[0]).toMatchObject({
        itemId: "task:cmd-open",
        status: "pending",
        taskStatus: "running",
      });
    });
  });

  it("hydrates turn-summary details when the range overlaps another turn", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("parent-turn"),
        sequence: 1,
        type: "turn/started",
        data: {},
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("child-turn"),
        sequence: 2,
        type: "turn/started",
        data: {},
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("child-turn"),
        sequence: 3,
        type: "item/completed",
        data: {
          item: {
            type: "toolCall",
            id: "child-tool",
            tool: "exec_command",
            arguments: { cmd: "pnpm test" },
            status: "completed",
          },
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("parent-turn"),
        sequence: 4,
        type: "item/completed",
        data: {
          item: {
            type: "agentMessage",
            id: "parent-message",
            text: "Parent is still working.",
          },
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("child-turn"),
        sequence: 5,
        type: "item/completed",
        data: {
          item: {
            type: "agentMessage",
            id: "child-message",
            text: "Child done.",
          },
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("child-turn"),
        sequence: 6,
        type: "turn/completed",
        data: {
          status: "completed",
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("parent-turn"),
        sequence: 7,
        type: "turn/completed",
        data: {
          status: "completed",
        },
      });

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );
      expect(timelineResponse.status).toBe(200);
      const timeline = threadTimelineResponseSchema.parse(
        await readJson(timelineResponse),
      );
      const childTurnRow = timeline.rows.find(
        (row): row is TimelineTurnRow =>
          row.kind === "turn" && row.turnId === "child-turn",
      );
      expect(childTurnRow).toBeDefined();
      if (!childTurnRow) {
        throw new Error("Expected child turn row");
      }

      const detailsResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline/turn-summary-details?turnId=${childTurnRow.turnId}&sourceSeqStart=${childTurnRow.sourceSeqStart}&sourceSeqEnd=${childTurnRow.sourceSeqEnd}`,
      );
      expect(detailsResponse.status).toBe(200);
      const details = timelineTurnSummaryDetailsResponseSchema.parse(
        await readJson(detailsResponse),
      );

      expect(details.rows.map((row) => row.kind)).toEqual(["work"]);
      expect(details.rows[0]?.kind).toBe("work");
      const detailRow = details.rows[0];
      if (detailRow?.kind === "work" && detailRow.workKind === "tool") {
        expect(detailRow.callId).toBe("child-tool");
      } else {
        throw new Error("Expected child tool detail row");
      }
    });
  });

  it("hydrates parent turn-summary details with delegated child rows", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);
      const providerThreadId = "provider-thread-1";

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId,
        scope: turnScope("parent-turn"),
        sequence: 1,
        type: "turn/started",
        data: {},
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId,
        scope: turnScope("parent-turn"),
        sequence: 2,
        type: "item/started",
        data: {
          item: {
            type: "toolCall",
            id: "agent-call",
            tool: "Agent",
            arguments: {
              description: "Map old Telegram integration",
              subagent_type: "general-purpose",
              prompt: "Map the old Telegram integration.",
            },
            status: "pending",
          },
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId,
        scope: turnScope("parent-turn"),
        sequence: 3,
        type: "item/completed",
        data: {
          item: {
            type: "toolCall",
            id: "agent-call",
            tool: "Agent",
            arguments: {
              description: "Map old Telegram integration",
              subagent_type: "general-purpose",
              prompt: "Map the old Telegram integration.",
            },
            status: "completed",
            result: "Async agent launched successfully.",
          },
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId,
        scope: turnScope("parent-turn"),
        sequence: 4,
        type: "turn/completed",
        data: { status: "completed" },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId,
        scope: turnScope("child-turn"),
        sequence: 5,
        type: "turn/started",
        data: {},
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId,
        scope: turnScope("child-turn"),
        sequence: 6,
        type: "item/completed",
        data: {
          item: {
            type: "agentMessage",
            id: "child-message",
            text: "Child mapped the Telegram integration.",
            parentToolCallId: "agent-call",
          },
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId,
        scope: turnScope("child-turn"),
        sequence: 7,
        type: "turn/completed",
        data: { status: "completed" },
      });

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );
      expect(timelineResponse.status).toBe(200);
      const timeline = threadTimelineResponseSchema.parse(
        await readJson(timelineResponse),
      );
      const parentTurnRow = timeline.rows.find(
        (row): row is TimelineTurnRow =>
          row.kind === "turn" && row.turnId === "parent-turn",
      );
      expect(parentTurnRow).toBeDefined();
      if (!parentTurnRow) {
        throw new Error("Expected parent turn row");
      }

      const detailsResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline/turn-summary-details?turnId=${parentTurnRow.turnId}&sourceSeqStart=${parentTurnRow.sourceSeqStart}&sourceSeqEnd=${parentTurnRow.sourceSeqEnd}&deferContent=true`,
      );
      expect(detailsResponse.status).toBe(200);
      const details = timelineTurnSummaryDetailsResponseSchema.parse(
        await readJson(detailsResponse),
      );
      const delegation = details.rows.find(
        (
          row,
        ): row is Extract<
          TimelineRow,
          { kind: "work"; workKind: "delegation" }
        > => row.kind === "work" && row.workKind === "delegation",
      );

      if (!delegation) {
        throw new Error("Expected delegation row");
      }
      expect(delegation.callId).toBe("agent-call");
      expect(delegation.childRows).toBeNull();

      const delegationResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline/turn-summary-details?turnId=${delegation.turnId}&sourceSeqStart=${delegation.sourceSeqStart}&sourceSeqEnd=${delegation.sourceSeqEnd}&itemId=${delegation.callId}`,
      );
      expect(delegationResponse.status).toBe(200);
      const delegationDetails = timelineTurnSummaryDetailsResponseSchema.parse(
        await readJson(delegationResponse),
      );
      expect(delegationDetails.rows).toEqual([
        expect.objectContaining({
          callId: "agent-call",
          childRows: expect.arrayContaining([
            expect.objectContaining({
              kind: "conversation",
              text: "Child mapped the Telegram integration.",
            }),
          ]),
        }),
      ]);
    });
  });

  it("expands the newest slice when a large delegation parent completes last", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);
      const providerThreadId = "provider-thread-1";
      const turnId = "parent-turn";
      const parentToolCallId = "agent-call";
      type EventInput = Parameters<typeof insertEvents>[2][number];
      const eventInputs: EventInput[] = [];
      let sequence = 0;
      const push = (
        event: Omit<EventInput, "environmentId" | "sequence" | "threadId">,
      ): void => {
        sequence += 1;
        eventInputs.push({
          ...event,
          environmentId: environment.id,
          sequence,
          threadId: thread.id,
        });
      };

      push({
        providerThreadId,
        scope: turnScope(turnId),
        type: "turn/started",
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({}),
      });
      push({
        providerThreadId,
        scope: turnScope(turnId),
        type: "item/started",
        itemId: parentToolCallId,
        itemKind: "toolCall",
        parentToolCallId: null,
        data: JSON.stringify({
          item: {
            type: "toolCall",
            id: parentToolCallId,
            tool: "Agent",
            arguments: { prompt: "Do the long task." },
            status: "pending",
          },
        }),
      });
      for (let item = 0; item < 200; item += 1) {
        const itemId = `command-${item}`;
        const command = "x".repeat(25_000);
        push({
          providerThreadId,
          scope: turnScope(turnId),
          type: "item/started",
          itemId,
          itemKind: "commandExecution",
          parentToolCallId,
          data: JSON.stringify({
            item: {
              type: "commandExecution",
              id: itemId,
              command,
              cwd: "/tmp/test",
              parentToolCallId,
              status: "pending",
              approvalStatus: null,
            },
          }),
        });
        push({
          providerThreadId,
          scope: turnScope(turnId),
          type: "item/completed",
          itemId,
          itemKind: "commandExecution",
          parentToolCallId,
          data: JSON.stringify({
            item: {
              type: "commandExecution",
              id: itemId,
              command,
              cwd: "/tmp/test",
              parentToolCallId,
              status: "completed",
              approvalStatus: null,
              exitCode: 0,
              aggregatedOutput: `output ${item}`,
            },
          }),
        });
      }
      push({
        providerThreadId,
        scope: turnScope(turnId),
        type: "item/completed",
        itemId: parentToolCallId,
        itemKind: "toolCall",
        parentToolCallId: null,
        data: JSON.stringify({
          item: {
            type: "toolCall",
            id: parentToolCallId,
            tool: "Agent",
            arguments: { prompt: "Do the long task." },
            result: "",
            status: "completed",
          },
        }),
      });
      push({
        providerThreadId,
        scope: turnScope(turnId),
        type: "turn/completed",
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({ status: "completed", providerThreadId }),
      });
      insertEvents(harness.deps.db, harness.deps.hub, eventInputs);

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );
      expect(timelineResponse.status).toBe(200);
      const timeline = threadTimelineResponseSchema.parse(
        await readJson(timelineResponse),
      );
      const turnRow = timeline.rows.find(
        (row): row is TimelineTurnRow => row.kind === "turn",
      );
      expect(turnRow).toBeDefined();
      if (!turnRow) {
        throw new Error("Expected a turn row");
      }
      expect(turnRow.sourceSeqStart).toBe(2);

      const detailsResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline/turn-summary-details?turnId=${turnRow.turnId}&sourceSeqStart=${turnRow.sourceSeqStart}&sourceSeqEnd=${turnRow.sourceSeqEnd}`,
      );
      expect(detailsResponse.status).toBe(200);
    });
  }, 10_000);

  it("hydrates turn-summary details with future accepted input context", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 101 }),
          input: [{ type: "text", text: "Requested turn prompt" }],
          target: { kind: "new-turn" },
          execution: {
            model: "gpt-4o-mini",
            reasoningLevel: "medium",
            permissionMode: "full",
            serviceTier: "fast",
            source: "client/turn/requested",
          },
          initiator: "user",
          senderThreadId: null,
          request: {
            method: "turn/start",
            params: {},
          },
          source: "tell",
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("requested-turn"),
        sequence: 2,
        type: "turn/started",
        data: {},
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("requested-turn"),
        sequence: 3,
        type: "item/completed",
        data: {
          item: {
            type: "toolCall",
            id: "requested-tool",
            tool: "exec_command",
            arguments: { cmd: "pnpm test" },
            status: "completed",
          },
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 4,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 202 }),
          input: [{ type: "text", text: "Other turn prompt" }],
          target: { kind: "new-turn" },
          execution: {
            model: "gpt-4o-mini",
            reasoningLevel: "medium",
            permissionMode: "full",
            serviceTier: "fast",
            source: "client/turn/requested",
          },
          initiator: "user",
          senderThreadId: null,
          request: {
            method: "turn/start",
            params: {},
          },
          source: "tell",
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("requested-turn"),
        sequence: 5,
        type: "item/completed",
        data: {
          item: {
            type: "agentMessage",
            id: "requested-message",
            text: "Requested turn done.",
          },
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("requested-turn"),
        sequence: 6,
        type: "turn/input/accepted",
        data: {
          clientRequestId: encodeClientTurnRequestIdNumber({ value: 101 }),
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("other-turn"),
        sequence: 7,
        type: "turn/input/accepted",
        data: {
          clientRequestId: encodeClientTurnRequestIdNumber({ value: 202 }),
        },
      });

      const detailsResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline/turn-summary-details?turnId=requested-turn&sourceSeqStart=1&sourceSeqEnd=5`,
      );
      expect(detailsResponse.status).toBe(200);
      const details = timelineTurnSummaryDetailsResponseSchema.parse(
        await readJson(detailsResponse),
      );

      const detailText = JSON.stringify(details.rows);
      expect(detailText).toContain("Requested turn prompt");
      expect(detailText).toContain("requested-tool");
      expect(detailText).not.toContain("Other turn prompt");
    });
  });

  it("hydrates a single-event turn-summary detail range", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
        sequence: 1,
        type: "turn/started",
        data: {},
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
        sequence: 2,
        type: "item/completed",
        data: {
          item: {
            type: "agentMessage",
            id: "assistant-1",
            text: "Single detail.",
          },
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
        sequence: 3,
        type: "turn/completed",
        data: {
          status: "completed",
        },
      });

      const detailsResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline/turn-summary-details?turnId=turn-1&sourceSeqStart=2&sourceSeqEnd=2`,
      );
      expect(detailsResponse.status).toBe(200);
      const details = timelineTurnSummaryDetailsResponseSchema.parse(
        await readJson(detailsResponse),
      );

      expect(details.rows).toHaveLength(1);
      expect(details.rows[0]?.kind).toBe("conversation");
      if (details.rows[0]?.kind === "conversation") {
        expect(details.rows[0].role).toBe("assistant");
        expect(details.rows[0].text).toBe("Single detail.");
        expect(details.rows[0].sourceSeqStart).toBe(2);
        expect(details.rows[0].sourceSeqEnd).toBe(2);
      }
    });
  });

  it("rejects invalid thread data query params with a 400", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline/turn-summary-details?turnId=turn-1&sourceSeqStart=oops&sourceSeqEnd=2`,
      );
      expect(response.status).toBe(400);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "invalid_request",
      });
    });
  });

  it("returns thread output and default execution options from stored events", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 101 }),
          input: [{ type: "text", text: "Explain the result" }],
          target: { kind: "new-turn" },
          execution: {
            model: "gpt-4o-mini",
            reasoningLevel: "medium",
            permissionMode: "full",
            serviceTier: "fast",
            source: "client/turn/requested",
          },
          initiator: "user",
          senderThreadId: null,
          request: {
            method: "turn/start",
            params: {},
          },
          source: "tell",
        },
      });
      seedTurnStarted(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        turnId: "turn-1",
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-output",
        scope: turnScope("turn-1"),
        sequence: 3,
        type: "item/completed",
        data: {
          item: {
            type: "agentMessage",
            id: "msg-1",
            text: "First assistant reply",
          },
        },
      });
      seedTurnStarted(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        turnId: "turn-2",
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-output",
        scope: turnScope("turn-2"),
        sequence: 5,
        type: "item/completed",
        data: {
          item: {
            type: "agentMessage",
            id: "msg-2",
            text: "Last assistant reply",
          },
        },
      });

      const outputResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/output`,
      );
      expect(outputResponse.status).toBe(200);
      await expect(readJson(outputResponse)).resolves.toEqual({
        output: "Last assistant reply",
      });

      const defaultsResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/default-execution-options`,
      );
      expect(defaultsResponse.status).toBe(200);
      await expect(readJson(defaultsResponse)).resolves.toEqual({
        model: "gpt-4o-mini",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "fast",
        source: "client/turn/requested",
      });
    });
  });

  it("skips malformed item/completed events and returns the last valid output", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);

      seedTurnStarted(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        turnId: "turn-1",
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-output",
        scope: turnScope("turn-1"),
        sequence: 2,
        type: "item/completed",
        data: {
          item: {
            type: "agentMessage",
            id: "msg-1",
            text: "Earlier assistant reply",
          },
        },
      });
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-output",
        scope: turnScope("turn-1"),
        itemId: "msg-2",
        itemKind: null,
        sequence: 3,
        type: "item/completed",
        data: {
          item: {
            id: "msg-2",
          },
        },
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/output`,
      );

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toEqual({
        output: "Earlier assistant reply",
      });
    });
  });

  it("returns the latest stored execution options from request events", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 201 }),
          input: [{ type: "text", text: "Initial request" }],
          target: { kind: "thread-start" },
          execution: {
            model: "gpt-5",
            reasoningLevel: "medium",
            permissionMode: "full",
            serviceTier: "default",
            source: "client/turn/requested",
          },
          initiator: "user",
          senderThreadId: null,
          request: {
            method: "thread/start",
            params: {},
          },
          source: "spawn",
        },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 2,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 202 }),
          input: [{ type: "text", text: "Follow up request" }],
          target: { kind: "new-turn" },
          execution: {
            model: "gpt-5-mini",
            reasoningLevel: "high",
            permissionMode: "workspace-write",
            serviceTier: "fast",
            source: "client/turn/requested",
          },
          initiator: "user",
          senderThreadId: null,
          request: {
            method: "turn/start",
            params: {},
          },
          source: "tell",
        },
      });

      const defaultsResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/default-execution-options`,
      );
      expect(defaultsResponse.status).toBe(200);
      await expect(readJson(defaultsResponse)).resolves.toEqual({
        model: "gpt-5-mini",
        reasoningLevel: "high",
        permissionMode: "accept-edits",
        serviceTier: "fast",
        source: "client/turn/requested",
      });
    });
  });

  it("returns sticky execution overrides in thread default execution options", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { providerId: "claude-code" },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 203 }),
          input: [{ type: "text", text: "Initial request" }],
          target: { kind: "new-turn" },
          execution: {
            model: "claude-sonnet-4-6",
            reasoningLevel: "medium",
            permissionMode: "full",
            serviceTier: "default",
            source: "client/turn/requested",
          },
          initiator: "user",
          senderThreadId: null,
          request: {
            method: "turn/start",
            params: {},
          },
          source: "tell",
        },
      });
      setThreadExecutionOverride(harness.db, {
        threadId: thread.id,
        modelOverride: "claude-opus-4-8",
        reasoningLevelOverride: "high",
      });

      const defaultsResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/default-execution-options`,
      );

      expect(defaultsResponse.status).toBe(200);
      await expect(readJson(defaultsResponse)).resolves.toEqual({
        model: "claude-opus-4-8",
        reasoningLevel: "high",
        permissionMode: "full",
        serviceTier: "default",
        source: "client/turn/requested",
      });
    });
  });

  it("returns null default execution options for stale stored provider capabilities", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: { providerId: "pi" },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 204 }),
          input: [{ type: "text", text: "Prior request" }],
          target: { kind: "new-turn" },
          execution: {
            model: "openai/codex-mini",
            reasoningLevel: "medium",
            permissionMode: "workspace-write",
            serviceTier: "default",
            source: "client/turn/requested",
          },
          initiator: "user",
          senderThreadId: null,
          request: {
            method: "turn/start",
            params: {},
          },
          source: "tell",
        },
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/default-execution-options`,
      );

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toBeNull();
    });
  });

  it("fails loudly when the latest stored request event is malformed", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 301 }),
          input: [{ type: "text", text: "Earlier valid request" }],
          target: { kind: "new-turn" },
          execution: {
            model: "gpt-5",
            serviceTier: "default",
            reasoningLevel: "medium",
            permissionMode: "full",
            source: "client/turn/requested",
          },
          initiator: "user",
          senderThreadId: null,
          request: {
            method: "turn/start",
            params: {},
          },
          source: "tell",
        },
      });
      seedStoredEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        itemId: null,
        itemKind: null,
        sequence: 2,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 302 }),
          input: [{ type: "text", text: "Malformed latest request" }],
          initiator: "user",
          senderThreadId: null,
          request: {
            method: "turn/start",
            params: {},
          },
          source: "tell",
        },
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/default-execution-options`,
      );

      expect(response.status).toBe(500);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "internal_error",
        message: expect.stringContaining(`thread ${thread.id}`),
      });
    });
  });

  it("marks threads as read and unread", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);

      const readResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/read`,
        {
          method: "POST",
        },
      );
      expect(readResponse.status).toBe(200);
      const readThread = threadReadResponseSchema.parse(
        await readJson(readResponse),
      );
      expect(readThread.lastReadAt).toBeTypeOf("number");
      const threadAfterRead = getThread(harness.db, thread.id);
      expect(threadAfterRead?.lastReadAt).toBeTypeOf("number");
      expect(threadAfterRead?.latestAttentionAt).toBe(thread.latestAttentionAt);

      const unreadResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/unread`,
        {
          method: "POST",
        },
      );
      expect(unreadResponse.status).toBe(200);
      await expect(readJson(unreadResponse)).resolves.toMatchObject({
        lastReadAt: null,
      });
      const threadAfterUnread = getThread(harness.db, thread.id);
      expect(threadAfterUnread?.lastReadAt).toBeNull();
      expect(threadAfterUnread?.latestAttentionAt).toBe(
        thread.latestAttentionAt,
      );
    });
  });

  it("creates and deletes thread queued messages", async () => {
    await withTestHarness(async (harness) => {
      const capture = vi.fn<TelemetryService["count"]>();
      harness.deps.telemetry = { ...harness.deps.telemetry, count: capture };
      const { environment, thread } = seedThreadFixture(harness);
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 401 }),
          input: [{ type: "text", text: "Earlier work" }],
          target: { kind: "new-turn" },
          execution: {
            model: "gpt-5",
            serviceTier: "default",
            reasoningLevel: "medium",
            permissionMode: "full",
            source: "client/turn/requested",
          },
          initiator: "user",
          senderThreadId: null,
          request: {
            method: "turn/start",
            params: {},
          },
          source: "tell",
        },
      });

      const createResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            input: [{ type: "text", text: "Queued message from test" }],
            reasoningLevel: "high",
            permissionMode: "full",
          }),
        },
      );
      expect(createResponse.status).toBe(201);
      const queuedMessage = queuedMessageIdResponseSchema.parse(
        await readJson(createResponse),
      );
      expect(
        getQueuedThreadMessage(harness.db, queuedMessage.id),
      ).toMatchObject({
        id: queuedMessage.id,
      });
      expect(capture).toHaveBeenCalledWith({
        name: "message_sent",
        initiator: "user",
        provider: "codex",
        isChildThread: false,
        messageSource: "queued_message",
      });
      const queuedMessageBeforeUpdate = getQueuedThreadMessage(
        harness.db,
        queuedMessage.id,
      );
      expect(queuedMessageBeforeUpdate).not.toBeNull();

      const updateResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${queuedMessage.id}`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            expectedUpdatedAt: queuedMessageBeforeUpdate?.updatedAt,
            input: [{ type: "text", text: "Edited queued message" }],
          }),
        },
      );
      expect(updateResponse.status).toBe(200);
      await expect(readJson(updateResponse)).resolves.toMatchObject({
        id: queuedMessage.id,
        content: [{ type: "text", text: "Edited queued message" }],
      });
      expect(
        getQueuedThreadMessage(harness.db, queuedMessage.id),
      ).toMatchObject({
        content: JSON.stringify([
          { type: "text", text: "Edited queued message", mentions: [] },
        ]),
        id: queuedMessage.id,
      });

      const deleteResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${queuedMessage.id}`,
        {
          method: "DELETE",
        },
      );
      expect(deleteResponse.status).toBe(200);
      await expect(readJson(deleteResponse)).resolves.toEqual({
        ok: true,
        progress: "complete",
      });
      expect(getQueuedThreadMessage(harness.db, queuedMessage.id)).toBeNull();
    });
  });

  it("queues public send requests with sender context while the target thread is active", async () => {
    await withTestHarness(async (harness) => {
      const capture = vi.fn<TelemetryService["count"]>();
      harness.deps.telemetry = { ...harness.deps.telemetry, count: capture };
      const { project, thread } = seedThreadFixture(harness, {
        thread: {
          status: "active",
        },
      });
      const senderThread = seedThread(harness.deps, {
        projectId: project.id,
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            input: [{ type: "text", text: "Queued active follow-up" }],
            mode: "queue-if-active",
            model: "gpt-5",
            permissionMode: "full",
            reasoningLevel: "medium",
            serviceTier: "default",
            senderThreadId: senderThread.id,
          }),
        },
      );

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        ok: true,
        delivery: "queued",
        queuedMessage: {
          id: expect.any(String),
          waitingOn: { kind: "thread-busy" },
          sendAt: null,
        },
      });
      const queuedRows = listQueuedThreadMessages(harness.db, thread.id);
      expect(queuedRows).toMatchObject([
        {
          senderThreadId: senderThread.id,
          threadId: thread.id,
        },
      ]);
      expect(JSON.parse(queuedRows[0]?.content ?? "null")).toEqual([
        { type: "text", text: "Queued active follow-up", mentions: [] },
      ]);
      expect(
        harness.db
          .select({ type: events.type })
          .from(events)
          .where(eq(events.threadId, thread.id))
          .all(),
      ).toEqual([]);
      expect(capture).not.toHaveBeenCalled();
    });
  });

  it("queues send requests whose senderThreadId is in another project", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness, {
        thread: {
          status: "active",
        },
      });
      const { host: otherHost } = seedHostSession(harness.deps, {
        id: "host-cross-project-sender",
      });
      const { project: otherProject } = seedProjectWithSource(harness.deps, {
        hostId: otherHost.id,
      });
      const crossProjectSender = seedThread(harness.deps, {
        projectId: otherProject.id,
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            input: [{ type: "text", text: "Cross-project attribution" }],
            mode: "queue-if-active",
            model: "gpt-5",
            permissionMode: "full",
            reasoningLevel: "medium",
            serviceTier: "default",
            senderThreadId: crossProjectSender.id,
          }),
        },
      );

      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject({
        ok: true,
        delivery: "queued",
        queuedMessage: {
          id: expect.any(String),
          waitingOn: { kind: "thread-busy" },
          sendAt: null,
        },
      });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toMatchObject([
        {
          senderThreadId: crossProjectSender.id,
          threadId: thread.id,
        },
      ]);
    });
  });

  it("sends queued sender messages as agent-originated turn requests", async () => {
    await withTestHarness(async (harness) => {
      const { project, thread } = seedThreadFixture(harness);
      const senderThread = seedThread(harness.deps, {
        projectId: project.id,
      });

      const createResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            input: [{ type: "text", text: "Queued agent follow-up" }],
            model: "gpt-5",
            permissionMode: "full",
            reasoningLevel: "medium",
            serviceTier: "default",
            senderThreadId: senderThread.id,
          }),
        },
      );
      expect(createResponse.status).toBe(201);
      const queuedMessage = queuedMessageIdResponseSchema.parse(
        await readJson(createResponse),
      );

      const sendResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${queuedMessage.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ mode: "auto" }),
        },
      );

      expect(sendResponse.status).toBe(200);
      const requestedEvent = harness.db
        .select({ data: events.data })
        .from(events)
        .where(eq(events.threadId, thread.id))
        .get();
      const requestedData = clientTurnRequestedDataSchema.parse(
        requestedEvent ? JSON.parse(requestedEvent.data) : null,
      );
      expect(requestedData).toMatchObject({
        initiator: "agent",
        senderThreadId: senderThread.id,
      });
      expect(requestedData.input[0]?.text).toBe(
        renderTemplate("agentThreadMessage", {
          messageText: "Queued agent follow-up",
          senderThreadId: senderThread.id,
        }),
      );
      expect(getQueuedThreadMessage(harness.db, queuedMessage.id)).toBeNull();
    });
  });

  it("reorders thread queued messages", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-thread-queued-message-reorder",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/thread-queued-message-reorder-source",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
      });
      const firstQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("First queued message"),
      });
      const secondQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Second queued message"),
      });
      const thirdQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Third queued message"),
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${thirdQueuedMessage.id}/order`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            previousQueuedMessageId: null,
            nextQueuedMessageId: firstQueuedMessage.id,
          }),
        },
      );

      expect(response.status).toBe(200);
      const queuedMessages = threadQueuedMessageListResponseSchema.parse(
        await readJson(response),
      );
      expect(queuedMessages.map((queuedMessage) => queuedMessage.id)).toEqual([
        thirdQueuedMessage.id,
        firstQueuedMessage.id,
        secondQueuedMessage.id,
      ]);
      expect(
        listQueuedThreadMessages(harness.db, thread.id).map(
          (queuedMessage) => queuedMessage.id,
        ),
      ).toEqual([
        thirdQueuedMessage.id,
        firstQueuedMessage.id,
        secondQueuedMessage.id,
      ]);
    });
  });

  it("maps queued message reorder not-found and invalid-neighbor errors", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-thread-queued-message-reorder-errors",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/thread-queued-message-reorder-errors-source",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
      });
      const firstQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("First queued message"),
      });
      const secondQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Second queued message"),
      });
      const thirdQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Third queued message"),
      });

      const notFoundResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/qmsg_missing/order`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            previousQueuedMessageId: null,
            nextQueuedMessageId: firstQueuedMessage.id,
          }),
        },
      );
      expect(notFoundResponse.status).toBe(404);
      await expect(readJson(notFoundResponse)).resolves.toMatchObject({
        code: "invalid_request",
        message: "Queued message not found",
      });

      const invalidNeighborResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${firstQueuedMessage.id}/order`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            previousQueuedMessageId: thirdQueuedMessage.id,
            nextQueuedMessageId: secondQueuedMessage.id,
          }),
        },
      );
      expect(invalidNeighborResponse.status).toBe(409);
      await expect(readJson(invalidNeighborResponse)).resolves.toMatchObject({
        code: "invalid_request",
        message: "Queued message order is invalid",
      });
    });
  });

  it("rejects grouping queued messages with different execution options", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-thread-queued-message-group-execution-errors",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/thread-queued-message-group-execution-errors-source",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
      });
      const firstQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("First queued message"),
        model: "gpt-5",
      });
      const secondQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Second queued message"),
        model: "gpt-5.5",
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/group-boundary`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            expectedGroupedPrefixQueuedMessageIds: [
              firstQueuedMessage.id,
              secondQueuedMessage.id,
            ],
            groupBoundaryQueuedMessageId: secondQueuedMessage.id,
          }),
        },
      );

      expect(response.status).toBe(409);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "invalid_request",
        message:
          "Queued messages with different execution options cannot be grouped",
      });
    });
  });

  it("rejects a stale queued-message group boundary prefix", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-thread-queued-message-group-stale-prefix",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/thread-queued-message-group-stale-prefix-source",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
      });
      const firstQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("First queued message"),
      });
      const secondQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Second queued message"),
      });
      const thirdQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Third queued message"),
      });
      expect(
        reorderQueuedThreadMessage({
          db: harness.db,
          notifier: harness.hub,
          threadId: thread.id,
          queuedMessageId: thirdQueuedMessage.id,
          previousQueuedMessageId: firstQueuedMessage.id,
          nextQueuedMessageId: secondQueuedMessage.id,
        }).kind,
      ).toBe("reordered");

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/group-boundary`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            expectedGroupedPrefixQueuedMessageIds: [
              firstQueuedMessage.id,
              secondQueuedMessage.id,
            ],
            groupBoundaryQueuedMessageId: secondQueuedMessage.id,
          }),
        },
      );

      expect(response.status).toBe(409);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "invalid_request",
        message: "Queued message order changed",
      });
    });
  });

  it("returns queued messages without notification for unchanged reorder requests", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-thread-queued-message-reorder-unchanged",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/thread-queued-message-reorder-unchanged-source",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
      });
      const firstQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("First queued message"),
      });
      const secondQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Second queued message"),
      });
      const thirdQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Third queued message"),
      });
      const notifyThread = vi.spyOn(harness.hub, "notifyThread");
      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${secondQueuedMessage.id}/order`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            previousQueuedMessageId: firstQueuedMessage.id,
            nextQueuedMessageId: thirdQueuedMessage.id,
          }),
        },
      );

      expect(response.status).toBe(200);
      const queuedMessages = threadQueuedMessageListResponseSchema.parse(
        await readJson(response),
      );
      expect(queuedMessages.map((queuedMessage) => queuedMessage.id)).toEqual([
        firstQueuedMessage.id,
        secondQueuedMessage.id,
        thirdQueuedMessage.id,
      ]);
      expect(notifyThread).not.toHaveBeenCalled();
    });
  });

  it("rejects stale and claimed queued message reorder requests", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-thread-queued-message-reorder-stale",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/thread-queued-message-reorder-stale-source",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
      });
      const firstQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("First queued message"),
      });
      const secondQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Second queued message"),
      });
      const thirdQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Third queued message"),
      });

      expect(
        deleteQueuedThreadMessage(
          harness.db,
          harness.hub,
          firstQueuedMessage.id,
        ),
      ).toBe(true);
      const staleResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${thirdQueuedMessage.id}/order`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            previousQueuedMessageId: null,
            nextQueuedMessageId: firstQueuedMessage.id,
          }),
        },
      );
      expect(staleResponse.status).toBe(409);
      await expect(readJson(staleResponse)).resolves.toMatchObject({
        code: "invalid_request",
        message: "Queued message order changed",
      });

      const claimedQueuedMessage = claimQueuedThreadMessageGroup(
        harness.db,
        harness.hub,
        secondQueuedMessage.id,
        { kind: "explicit-send" },
      )?.[0];
      expect(claimedQueuedMessage?.id).toBe(secondQueuedMessage.id);
      const claimedResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${secondQueuedMessage.id}/order`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            previousQueuedMessageId: null,
            nextQueuedMessageId: thirdQueuedMessage.id,
          }),
        },
      );
      expect(claimedResponse.status).toBe(409);
      await expect(readJson(claimedResponse)).resolves.toMatchObject({
        code: "invalid_request",
        message: "Queued message is already being sent",
      });
    });
  });

  it("auto-sends queued messages created on idle provider threads", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-queued-message-create-idle-auto-send",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/queued-message-create-idle-auto-send-source",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/queued-message-create-idle-auto-send-environment",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "idle",
      });
      seedThreadRuntimeState(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-queued-message-create-idle-auto-send",
      });

      const createResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            input: [{ type: "text", text: "Queued message ready to send" }],
            permissionMode: "full",
          }),
        },
      );
      expect(createResponse.status).toBe(201);
      const queuedMessage = queuedMessageIdResponseSchema.parse(
        await readJson(createResponse),
      );

      const queued = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === thread.id,
      );
      expect(queued.command).toMatchObject({
        environmentId: environment.id,
        input: [{ type: "text", text: "Queued message ready to send" }],
        resumeContext: {
          providerThreadId: "provider-queued-message-create-idle-auto-send",
        },
      });
      expect("inputGroups" in queued.command).toBe(false);
      const requestedEvent = harness.db
        .select({ data: events.data })
        .from(events)
        .where(
          and(
            eq(events.threadId, thread.id),
            eq(events.type, "client/turn/requested"),
          ),
        )
        .get();
      expect(requestedEvent).toBeTruthy();
      expect(
        Object.hasOwn(JSON.parse(requestedEvent!.data), "inputGroups"),
      ).toBe(false);
      expect(getQueuedThreadMessage(harness.db, queuedMessage.id)).toBeNull();
      expect(getThread(harness.db, thread.id)?.status).toBe("active");
    });
  });

  it("sends the contiguous lead queued-message group as one turn request", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness, {
        thread: {
          status: "idle",
        },
      });
      seedThreadRuntimeState(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-queued-message-group",
      });
      const firstQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("First grouped queued message"),
      });
      const secondQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Second grouped queued message"),
      });
      const thirdQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Ungrouped queued message"),
      });
      expect(
        setQueuedThreadMessageGroupBoundary({
          db: harness.db,
          notifier: harness.hub,
          threadId: thread.id,
          expectedGroupedPrefixQueuedMessageIds: [
            firstQueuedMessage.id,
            secondQueuedMessage.id,
          ],
          groupBoundaryQueuedMessageId: secondQueuedMessage.id,
        }).kind,
      ).toBe("updated");

      const sendResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${firstQueuedMessage.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ mode: "auto" }),
        },
      );
      expect(sendResponse.status, await sendResponse.clone().text()).toBe(200);

      const queued = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === thread.id,
      );
      expect(queued.command).toMatchObject({
        input: [
          { type: "text", text: "First grouped queued message" },
          { type: "text", text: "\n\n" },
          { type: "text", text: "Second grouped queued message" },
        ],
        inputGroups: [
          [{ type: "text", text: "First grouped queued message" }],
          [{ type: "text", text: "Second grouped queued message" }],
        ],
        target: { mode: "auto", expectedTurnId: null },
      });

      expect(
        getQueuedThreadMessage(harness.db, firstQueuedMessage.id),
      ).toBeNull();
      expect(
        getQueuedThreadMessage(harness.db, secondQueuedMessage.id),
      ).toBeNull();
      expect(
        getQueuedThreadMessage(harness.db, thirdQueuedMessage.id),
      ).toMatchObject({
        id: thirdQueuedMessage.id,
      });

      const requestedEvents = harness.db
        .select({
          data: events.data,
        })
        .from(events)
        .where(
          and(
            eq(events.threadId, thread.id),
            eq(events.type, "client/turn/requested"),
          ),
        )
        .all();
      const groupedRequestEvents = requestedEvents.filter((event) =>
        Object.hasOwn(JSON.parse(event.data), "inputGroups"),
      );
      expect(groupedRequestEvents).toHaveLength(1);
      const eventData = JSON.parse(groupedRequestEvents[0]!.data) as {
        inputGroups: { text: string; type: "text" }[][];
      };
      expect(eventData.inputGroups.map((group) => group[0]?.text)).toEqual([
        "First grouped queued message",
        "Second grouped queued message",
      ]);

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );
      expect(timelineResponse.status).toBe(200);
      const timeline = threadTimelineResponseSchema.parse(
        await readJson(timelineResponse),
      );
      const userRows = timeline.rows.filter(
        (row) => row.kind === "conversation" && row.role === "user",
      );
      expect(userRows.map((row) => row.text).slice(-2)).toEqual([
        "First grouped queued message",
        "Second grouped queued message",
      ]);
    });
  });

  it("lists queued thread messages", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("First queued message"),
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
      });
      seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Second queued message"),
        model: "gpt-5",
        reasoningLevel: "high",
        permissionMode: "full",
        serviceTier: "fast",
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages`,
      );

      expect(response.status).toBe(200);
      const queuedMessages = threadQueuedMessageListResponseSchema.parse(
        await readJson(response),
      );
      expect(queuedMessages).toHaveLength(2);
      expect(queuedMessages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            content: textInput("First queued message"),
            model: "gpt-5",
            reasoningLevel: "medium",
            permissionMode: "full",
            serviceTier: "default",
          }),
          expect.objectContaining({
            content: textInput("Second queued message"),
            model: "gpt-5",
            reasoningLevel: "high",
            permissionMode: "full",
            serviceTier: "fast",
          }),
        ]),
      );
    });
  });

  it("inherits thread default execution options when queued message overrides are omitted", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "client/turn/requested",
        scope: threadScope(),
        data: {
          direction: "outbound",
          requestId: encodeClientTurnRequestIdNumber({ value: 501 }),
          input: [{ type: "text", text: "Earlier work" }],
          target: { kind: "new-turn" },
          execution: {
            model: "gpt-5",
            serviceTier: "default",
            reasoningLevel: "medium",
            permissionMode: "full",
            source: "client/turn/requested",
          },
          initiator: "user",
          senderThreadId: null,
          request: {
            method: "turn/start",
            params: {},
          },
          source: "tell",
        },
      });

      const createResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            input: [{ type: "text", text: "Queued message from test" }],
          }),
        },
      );
      expect(createResponse.status).toBe(201);
      const queuedMessage = queuedMessageIdResponseSchema.parse(
        await readJson(createResponse),
      );
      expect(
        getQueuedThreadMessage(harness.db, queuedMessage.id),
      ).toMatchObject({
        id: queuedMessage.id,
        model: "gpt-5",
        serviceTier: "default",
        reasoningLevel: "medium",
        permissionMode: "full",
      });
    });
  });

  it("persists queued message model and service tier and clears the queued message after reprovision send", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/queued-message-reprovision",
        status: "error",
        environmentProviderId: "personal-workspace",
        environmentProviderPluginId: "bb-plugin-environment-personal-workspace",
        isGitRepo: false,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });
      installFakeEnvironmentProvider({
        id: "personal-workspace",
        pluginId: "bb-plugin-environment-personal-workspace",
        displayName: "Personal folder",
        requires: {
          projectCheckout: false,
          gitCheckout: false,
          gitRemote: false,
          projectless: false,
        },
        decide: () => ({
          action: "ready",
          environment: {
            type: "host",
            hostId: host.id,
            path: "/tmp/queued-message-reprovision-rebuilt",
          },
        }),
      });

      const createResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            input: [{ type: "text", text: "Queued message from test" }],
            model: "gpt-5",
            serviceTier: "default",
            reasoningLevel: "high",
            permissionMode: "full",
          }),
        },
      );
      expect(createResponse.status).toBe(201);
      const createdQueuedMessage = threadQueuedMessageSchema.parse(
        await readJson(createResponse),
      );
      expect(createdQueuedMessage).toMatchObject({
        model: "gpt-5",
        serviceTier: "default",
      });

      const sendResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${createdQueuedMessage.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ mode: "auto" }),
        },
      );

      expect(sendResponse.status).toBe(200);
      expect(
        getQueuedThreadMessage(harness.db, createdQueuedMessage.id),
      ).toBeNull();
      await reportNextEnvironmentAttachSuccess(harness, thread.id);
      const startCommand = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === thread.id,
      );
      expect(startCommand.command.type).toBe("thread.start");
      const requestedEvent = harness.db
        .select({ data: events.data })
        .from(events)
        .where(eq(events.threadId, thread.id))
        .orderBy(events.sequence)
        .all()
        .find((event) => {
          const parsed = JSON.parse(event.data) as {
            execution?: { model?: string; serviceTier?: string };
          };
          return parsed.execution?.model === "gpt-5";
        });
      expect(requestedEvent).toBeTruthy();
      expect(
        requestedEvent ? JSON.parse(requestedEvent.data) : null,
      ).toMatchObject({
        execution: {
          model: "gpt-5",
          serviceTier: "default",
        },
      });
      expect(
        harness.db
          .select({ id: events.id })
          .from(events)
          .where(
            and(
              eq(events.threadId, thread.id),
              eq(events.type, "client/turn/requested"),
            ),
          )
          .all(),
      ).toHaveLength(1);
    });
  });

  it("keeps queued messages when reprovision dispatch is rejected", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/queued-message-reprovision-rejected",
        status: "error",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });
      const queuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Queued message survives rejected reprovision"),
      });

      const sendResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${queuedMessage.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ mode: "auto" }),
        },
      );

      expect(sendResponse.status).toBe(409);
      expect(
        getQueuedThreadMessage(harness.db, queuedMessage.id),
      ).toMatchObject({
        id: queuedMessage.id,
        claimedAt: null,
        claimToken: null,
      });
      expect(
        harness.db
          .select({ id: events.id })
          .from(events)
          .where(
            and(
              eq(events.threadId, thread.id),
              eq(events.type, "client/turn/requested"),
            ),
          )
          .all(),
      ).toHaveLength(0);
    });
  });

  it("persists queued reprovision request before starting the provision command", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/queued-message-immediate-reprovision",
        status: "error",
        environmentProviderId: "personal-workspace",
        environmentProviderPluginId: "bb-plugin-environment-personal-workspace",
        isGitRepo: false,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });
      const queuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Queued message before immediate reprovision"),
      });
      installFakeEnvironmentProvider({
        id: "personal-workspace",
        pluginId: "bb-plugin-environment-personal-workspace",
        displayName: "Personal folder",
        requires: {
          projectCheckout: false,
          gitCheckout: false,
          gitRemote: false,
          projectless: false,
        },
        decide: () => ({
          action: "ready",
          environment: {
            type: "host",
            hostId: host.id,
            path: "/tmp/queued-message-immediate-reprovision-rebuilt",
          },
        }),
      });
      let stateAtProvisionStart: {
        activeContextStage: string | null;
        queuedMessageExists: boolean;
        requestEventCount: number;
      } | null = null;

      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request): HostRpcHandlerResult => {
          if (request.command.type === "environment.attach") {
            const currentThread = getThread(harness.db, thread.id);
            stateAtProvisionStart = {
              activeContextStage:
                currentThread?.status !== "starting"
                  ? "inactive"
                  : (getPreparingEnvironment(harness.db, thread.id)?.status ??
                    (currentThread.environmentId === null
                      ? null
                      : (getEnvironment(harness.db, currentThread.environmentId)
                          ?.status ?? null))),
              queuedMessageExists:
                getQueuedThreadMessage(harness.db, queuedMessage.id) !== null,
              requestEventCount: harness.db
                .select({ id: events.id })
                .from(events)
                .where(
                  and(
                    eq(events.threadId, thread.id),
                    eq(events.type, "client/turn/requested"),
                  ),
                )
                .all().length,
            };
            return {
              ok: true,
              result: {
                path: request.command.path,
                isGitRepo: true,
                isWorktree: false,
                branchName: `bb/${thread.id}`,
                defaultBranch: "main",
                transcript: [],
              },
            };
          }
          if (request.command.type === "thread.start") {
            return {
              ok: true,
              result: { providerThreadId: "provider-immediate-reprovision" },
            };
          }
          if (request.command.type === "host.read_workspace_agent_context") {
            return { ok: true, result: EMPTY_WORKSPACE_AGENT_CONTEXT };
          }
          throw new Error(`Unexpected RPC command ${request.command.type}`);
        },
      });

      const sendResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${queuedMessage.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ mode: "auto" }),
        },
      );

      expect(sendResponse.status, await sendResponse.clone().text()).toBe(200);
      await vi.waitFor(() =>
        expect(stateAtProvisionStart).toEqual({
          activeContextStage: "provisioning",
          queuedMessageExists: false,
          requestEventCount: 1,
        }),
      );
      await vi.waitFor(() => {
        expect(
          responder.requests.some(
            (request) =>
              request.command.type === "thread.start" &&
              request.command.threadId === thread.id,
          ),
        ).toBe(true);
      });
    });
  });

  it("preserves grouped queued messages and consumes them during reprovision send", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/grouped-queued-message-reprovision",
        status: "error",
        environmentProviderId: "personal-workspace",
        environmentProviderPluginId: "bb-plugin-environment-personal-workspace",
        isGitRepo: false,
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });
      const firstQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("First reprovision grouped message"),
      });
      const secondQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        content: textInput("Second reprovision grouped message"),
      });
      installFakeEnvironmentProvider({
        id: "personal-workspace",
        pluginId: "bb-plugin-environment-personal-workspace",
        displayName: "Personal folder",
        requires: {
          projectCheckout: false,
          gitCheckout: false,
          gitRemote: false,
          projectless: false,
        },
        decide: () => ({
          action: "ready",
          environment: {
            type: "host",
            hostId: host.id,
            path: "/tmp/grouped-queued-message-reprovision-rebuilt",
          },
        }),
      });
      expect(
        setQueuedThreadMessageGroupBoundary({
          db: harness.db,
          notifier: harness.hub,
          threadId: thread.id,
          expectedGroupedPrefixQueuedMessageIds: [
            firstQueuedMessage.id,
            secondQueuedMessage.id,
          ],
          groupBoundaryQueuedMessageId: secondQueuedMessage.id,
        }).kind,
      ).toBe("updated");

      const sendResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${firstQueuedMessage.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ mode: "auto" }),
        },
      );

      expect(sendResponse.status, await sendResponse.clone().text()).toBe(200);
      expect(
        getQueuedThreadMessage(harness.db, firstQueuedMessage.id),
      ).toBeNull();
      expect(
        getQueuedThreadMessage(harness.db, secondQueuedMessage.id),
      ).toBeNull();

      await reportNextEnvironmentAttachSuccess(harness, thread.id);
      const startCommand = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === thread.id,
      );

      const requestedEvent = harness.db
        .select({ data: events.data })
        .from(events)
        .where(
          and(
            eq(events.threadId, thread.id),
            eq(events.type, "client/turn/requested"),
          ),
        )
        .get();
      expect(requestedEvent).toBeTruthy();
      const requestedData = JSON.parse(requestedEvent?.data ?? "{}") as {
        inputGroups?: { text: string; type: "text" }[][];
      };
      expect(requestedData.inputGroups?.map((group) => group[0]?.text)).toEqual(
        [
          "First reprovision grouped message",
          "Second reprovision grouped message",
        ],
      );

      if (startCommand.command.type !== "thread.start") {
        throw new Error("Expected thread.start command");
      }
      expect(
        startCommand.command.inputGroups?.map((group) => {
          const firstInput = group[0];
          return firstInput?.type === "text" ? firstInput.text : undefined;
        }),
      ).toEqual([
        "First reprovision grouped message",
        "Second reprovision grouped message",
      ]);
    });
  });

  it("sends grouped queued sender messages with matching input and inputGroups", async () => {
    await withTestHarness(async (harness) => {
      const { environment, project, thread } = seedThreadFixture(harness, {
        thread: {
          status: "active",
        },
      });
      const senderThread = seedThread(harness.deps, {
        projectId: project.id,
      });
      seedThreadIdentity(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-active-grouped-sender",
        sequence: 1,
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-active-grouped-sender",
        scope: turnScope("turn-active-grouped-sender"),
        sequence: 2,
        type: "turn/started",
        data: {},
      });
      const firstQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        senderThreadId: senderThread.id,
        content: textInput("First grouped sender message"),
      });
      const secondQueuedMessage = seedQueuedMessage(harness.deps, {
        threadId: thread.id,
        senderThreadId: senderThread.id,
        content: textInput("Second grouped sender message"),
      });
      expect(
        setQueuedThreadMessageGroupBoundary({
          db: harness.db,
          notifier: harness.hub,
          threadId: thread.id,
          expectedGroupedPrefixQueuedMessageIds: [
            firstQueuedMessage.id,
            secondQueuedMessage.id,
          ],
          groupBoundaryQueuedMessageId: secondQueuedMessage.id,
        }).kind,
      ).toBe("updated");

      const sendResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${firstQueuedMessage.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ mode: "auto" }),
        },
      );
      expect(sendResponse.status, await sendResponse.clone().text()).toBe(200);

      const firstFormattedText = renderTemplate("agentThreadMessage", {
        messageText: "First grouped sender message",
        senderThreadId: senderThread.id,
      });
      const secondFormattedText = renderTemplate("agentThreadMessage", {
        messageText: "Second grouped sender message",
        senderThreadId: senderThread.id,
      });
      const expectedInput = [
        { type: "text", text: firstFormattedText, mentions: [] },
        { type: "text", text: "\n\n", mentions: [] },
        { type: "text", text: secondFormattedText, mentions: [] },
      ];
      const expectedInputGroups = [
        [{ type: "text", text: firstFormattedText, mentions: [] }],
        [{ type: "text", text: secondFormattedText, mentions: [] }],
      ];
      const queued = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "turn.submit" && command.threadId === thread.id,
      );
      expect(queued.command).toMatchObject({
        input: expectedInput,
        inputGroups: expectedInputGroups,
        target: {
          mode: "auto",
          expectedTurnId: "turn-active-grouped-sender",
        },
      });
      if (queued.command.type !== "turn.submit") {
        throw new Error("Expected turn.submit command");
      }
      expect(queued.command.input).toEqual(
        queued.command.inputGroups?.flatMap((input, index) =>
          index === 0
            ? input
            : [{ type: "text" as const, text: "\n\n", mentions: [] }, ...input],
        ),
      );

      const requestedEvent = harness.db
        .select({ data: events.data })
        .from(events)
        .where(
          and(
            eq(events.threadId, thread.id),
            eq(events.type, "client/turn/requested"),
          ),
        )
        .orderBy(events.sequence)
        .all()
        .at(-1);
      expect(requestedEvent).toBeTruthy();
      const requestedData = JSON.parse(requestedEvent?.data ?? "{}") as {
        input?: unknown;
        inputGroups?: unknown;
      };
      expect(requestedData.input).toEqual(expectedInput);
      expect(requestedData.inputGroups).toEqual(expectedInputGroups);
    });
  });

  it("keeps queued messages when send is attempted while a starting thread is still starting", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, {
        id: "host-queued-message-created-thread-send",
      });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/queued-message-created-thread-send",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/queued-message-created-thread-send",
      });

      const createThreadResponse = await harness.app.request(
        "/api/v1/threads",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            origin: "app",
            projectId: project.id,
            providerId: "codex",
            model: "gpt-5",
            input: [{ type: "text", text: "Initial start request" }],
            environment: {
              type: "reuse",
              environmentId: environment.id,
            },
          }),
        },
      );

      expect(createThreadResponse.status).toBe(201);
      const createdThread = threadSchema.parse(
        await readJson(createThreadResponse),
      );
      expect(createdThread.status).toBe("starting");

      const createQueuedThreadMessageResponse = await harness.app.request(
        `/api/v1/threads/${createdThread.id}/queued-messages`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({
            input: [
              {
                type: "text",
                text: "Queued message follow-up while starting",
              },
            ],
          }),
        },
      );
      expect(createQueuedThreadMessageResponse.status).toBe(201);
      const createdQueuedMessage = queuedMessageIdResponseSchema.parse(
        await readJson(createQueuedThreadMessageResponse),
      );

      const sendResponse = await harness.app.request(
        `/api/v1/threads/${createdThread.id}/queued-messages/${createdQueuedMessage.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ mode: "auto" }),
        },
      );

      expect(sendResponse.status).toBe(409);
      await expect(readJson(sendResponse)).resolves.toMatchObject({
        code: "queued_message_still_waiting",
      });
      expect(
        getQueuedThreadMessage(harness.db, createdQueuedMessage.id),
      ).toMatchObject({
        id: createdQueuedMessage.id,
        waitingOn: JSON.stringify({ kind: "provisioning" }),
      });
      const requestedEvents = harness.db
        .select({ type: events.type })
        .from(events)
        .where(eq(events.threadId, createdThread.id))
        .all()
        .filter((event) => event.type === "client/turn/requested");
      expect(requestedEvents).toHaveLength(1);
      expect(
        harness.db
          .select({ id: queuedThreadMessages.id })
          .from(queuedThreadMessages)
          .where(eq(queuedThreadMessages.threadId, createdThread.id))
          .all(),
      ).toHaveLength(1);
    });
  });

  it("lists thread storage files via host.list_files", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/project-source",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/project-source",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });
      const threadStoragePath = `/tmp/bb-host-data/${host.id}/thread-storage/${thread.id}`;

      const filesPromise = harness.app.request(
        `/api/v1/threads/${thread.id}/thread-storage/files?query=notes`,
      );
      const filesCommand = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "host.list_files" &&
          command.path === threadStoragePath,
      );
      expect(filesCommand.command).toMatchObject({
        path: threadStoragePath,
        query: "notes",
        limit: 1000,
      });
      await reportQueuedCommandSuccess(harness, filesCommand, {
        files: [
          { path: "notes/plan.md", name: "plan.md" },
          { path: "notes/todo.md", name: "todo.md" },
        ],
        truncated: false,
      });
      const filesResponse = await filesPromise;
      expect(filesResponse.status).toBe(200);
      await expect(readJson(filesResponse)).resolves.toEqual({
        files: [
          { path: "notes/plan.md", name: "plan.md" },
          { path: "notes/todo.md", name: "todo.md" },
        ],
        truncated: false,
        storageRootPath: threadStoragePath,
      });
    });
  });

  it("lists thread storage paths via host.list_paths", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/project-source",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/project-source",
      });
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
      });
      const threadStoragePath = `/tmp/bb-host-data/${host.id}/thread-storage/${thread.id}`;

      const pathsPromise = harness.app.request(
        `/api/v1/threads/${thread.id}/thread-storage/paths?query=notes&includeFiles=true&includeDirectories=true`,
      );
      const pathsCommand = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "host.list_paths" &&
          command.rootPaths[0] === threadStoragePath,
      );
      expect(pathsCommand.command).toMatchObject({
        rootPaths: [threadStoragePath],
        followRootSymlink: false,
        query: "notes",
        limit: 1000,
        includeFiles: true,
        includeDirectories: true,
        includeHidden: false,
        excludeNames: expect.arrayContaining(["node_modules"]),
      });
      await reportQueuedCommandSuccess(harness, pathsCommand, {
        paths: [
          {
            kind: "directory",
            path: "notes",
            name: "notes",
            score: 100,
            positions: [0, 1, 2, 3, 4],
            rootPath: threadStoragePath,
          },
          {
            kind: "file",
            path: "notes/plan.md",
            name: "plan.md",
            score: 75,
            positions: [0, 1, 2, 3, 4],
            rootPath: threadStoragePath,
          },
        ],
        truncated: false,
      });
      const pathsResponse = await pathsPromise;
      expect(pathsResponse.status).toBe(200);
      await expect(readJson(pathsResponse)).resolves.toEqual({
        paths: [
          {
            kind: "directory",
            path: "notes",
            name: "notes",
            score: 100,
            positions: [0, 1, 2, 3, 4],
          },
          {
            kind: "file",
            path: "notes/plan.md",
            name: "plan.md",
            score: 75,
            positions: [0, 1, 2, 3, 4],
          },
        ],
        truncated: false,
        storageRootPath: threadStoragePath,
      });
    });
  });

  it("lists thread storage files without requiring a ready environment", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/project-source",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/project-source",
        status: "provisioning",
      });
      harness.db
        .update(environments)
        .set({
          path: null,
          status: "provisioning",
          updatedAt: Date.now(),
        })
        .where(eq(environments.id, environment.id))
        .run();
      const thread = seedThread(harness.deps, {
        projectId: project.id,
        environmentId: environment.id,
        status: "starting",
      });
      const threadStoragePath = `/tmp/bb-host-data/${host.id}/thread-storage/${thread.id}`;

      const filesPromise = harness.app.request(
        `/api/v1/threads/${thread.id}/thread-storage/files`,
      );
      const filesCommand = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "host.list_files" &&
          command.path === threadStoragePath,
      );
      await reportQueuedCommandSuccess(harness, filesCommand, {
        files: [{ path: "notes/plan.md", name: "plan.md" }],
        truncated: false,
      });

      const filesResponse = await filesPromise;
      expect(filesResponse.status).toBe(200);
      await expect(readJson(filesResponse)).resolves.toEqual({
        files: [{ path: "notes/plan.md", name: "plan.md" }],
        truncated: false,
        storageRootPath: threadStoragePath,
      });
    });
  });

  it("returns an empty thread storage file list when the durable storage is absent", async () => {
    await withTestHarness(async (harness) => {
      const { host, thread } = seedThreadFixture(harness);
      const threadStoragePath = `/tmp/bb-host-data/${host.id}/thread-storage/${thread.id}`;

      const filesPromise = harness.app.request(
        `/api/v1/threads/${thread.id}/thread-storage/files`,
      );
      const filesCommand = await waitForQueuedCommand(
        harness,
        ({ command }) => command.type === "host.list_files",
      );
      const filesErrorResponse = await reportQueuedCommandError(
        harness,
        filesCommand,
        {
          errorCode: "ENOENT",
          errorMessage: "Path does not exist",
        },
      );
      expect(filesErrorResponse.status).toBe(200);

      const filesResponse = await filesPromise;
      expect(filesResponse.status).toBe(200);
      await expect(readJson(filesResponse)).resolves.toEqual({
        files: [],
        truncated: false,
        storageRootPath: threadStoragePath,
      });
    });
  });

  it("filters and reverse-pages thread events", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "system/error",
        scope: threadScope(),
        data: { message: "first" },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
        sequence: 2,
        type: "item/completed",
        data: { item: { type: "agentMessage", id: "msg-1", text: "Reply" } },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 3,
        type: "system/error",
        scope: threadScope(),
        data: { message: "second" },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 4,
        type: "system/manager/user_message",
        scope: threadScope(),
        data: { text: "excluded" },
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/events?types=system%2Ferror%2Citem%2Fcompleted&order=desc&beforeSeq=4&limit=2`,
      );
      expect(response.status).toBe(200);
      await expect(readJson(response)).resolves.toMatchObject([
        { seq: 3, type: "system/error" },
        { seq: 2, type: "item/completed" },
      ]);
    });
  });

  it("rejects thread event list pages above the public limit", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);
      for (let sequence = 1; sequence <= 101; sequence += 1) {
        seedEvent(harness.deps, {
          data: { message: `error ${sequence}` },
          environmentId: environment.id,
          scope: threadScope(),
          sequence,
          threadId: thread.id,
          type: "system/error",
        });
      }

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/events?limit=1000`,
      );
      expect(response.status).toBe(400);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "invalid_request",
        message:
          "limit cannot exceed 100 events per request: read further pages with afterSeq or beforeSeq",
      });

      const atLimit = await harness.app.request(
        `/api/v1/threads/${thread.id}/events?limit=100`,
      );
      expect(atLimit.status).toBe(200);
      await expect(readJson(atLimit)).resolves.toHaveLength(100);
    });
  });

  it("reads a thread event page through the SDK with the size as a number or a decimal string, pages on from the seq of an event, and refuses a size over the limit", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);
      for (let sequence = 1; sequence <= 3; sequence += 1) {
        seedEvent(harness.deps, {
          data: { message: `error ${sequence}` },
          environmentId: environment.id,
          scope: threadScope(),
          sequence,
          threadId: thread.id,
          type: "system/error",
        });
      }
      const sdk = createBbSdk({
        transport: createHttpTransport({
          baseUrl: "http://localhost",
          runtime: "node",
          fetch: async (input, init) =>
            harness.app.fetch(new Request(input, init)),
        }),
      });

      const asNumber = await sdk.threads.events.list({
        limit: 2,
        threadId: thread.id,
      });
      expect(asNumber.map((event) => event.seq)).toEqual([1, 2]);
      await expect(
        sdk.threads.events.list({ limit: "2", threadId: thread.id }),
      ).resolves.toEqual(asNumber);

      const [, second] = asNumber;
      if (second === undefined) {
        throw new Error("expected two events");
      }
      await expect(
        sdk.threads.events.list({ afterSeq: second.seq, threadId: thread.id }),
      ).resolves.toMatchObject([{ seq: 3 }]);
      await expect(
        sdk.threads.events.list({
          beforeSeq: second.seq,
          order: "desc",
          threadId: thread.id,
        }),
      ).resolves.toMatchObject([{ seq: 1 }]);

      for (const limit of [101, "101"]) {
        await expect(
          sdk.threads.events.list({ limit, threadId: thread.id }),
        ).rejects.toMatchObject({
          code: "invalid_request",
          message:
            "HTTP 400: limit cannot exceed 100 events per request: read further pages with afterSeq or beforeSeq",
          status: 400,
        });
      }
    });
  });

  it("says where the timeline anchors come from when one is missing or made up", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "system/error",
        scope: threadScope(),
        data: { message: "first" },
      });
      const pairMessage =
        "beforeAnchorSeq and beforeAnchorId must be provided together: they are the anchorSeq and anchorId of the timelinePage.olderCursor of the page read before. Leave both out for the latest page";

      for (const oneAnchorAlone of ["beforeAnchorSeq=1", "beforeAnchorId=1"]) {
        const response = await harness.app.request(
          `/api/v1/threads/${thread.id}/timeline?${oneAnchorAlone}`,
        );
        expect(response.status).toBe(400);
        await expect(readJson(response)).resolves.toMatchObject({
          code: "invalid_request",
          message: pairMessage,
        });
      }

      const anchorIdMadeUpFromSeq = encodeURIComponent(
        `${thread.id}:user-seed:1`,
      );
      const madeUp = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline?beforeAnchorSeq=1&beforeAnchorId=${anchorIdMadeUpFromSeq}`,
      );
      expect(madeUp.status).toBe(400);
      await expect(readJson(madeUp)).resolves.toMatchObject({
        code: "invalid_request",
        message:
          "Timeline pagination cursor is not valid or no longer available: beforeAnchorSeq and beforeAnchorId must be the timelinePage.olderCursor of a page of this thread's timeline, unchanged. Reload the latest page and page from its olderCursor",
      });
    });
  });

  it("rejects invalid thread event list filters", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/events?types=not-a-real-event`,
      );
      expect(response.status).toBe(400);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "invalid_request",
        message: "Invalid thread event types",
      });
    });
  });

  it("fails loudly when stored queued message content is malformed", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);
      const now = Date.now();
      const queuedMessageId = createQueuedThreadMessageId();
      const queuedMessage = harness.db
        .insert(queuedThreadMessages)
        .values({
          id: queuedMessageId,
          threadId: thread.id,
          content: "not-json",
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          permissionMode: "full",
          state: "queued",
          sortKey: "V",
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/queued-messages/${queuedMessage.id}/send`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
          },
          body: JSON.stringify({ mode: "auto" }),
        },
      );

      expect(response.status).toBe(500);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "internal_error",
        message: expect.stringContaining(`queued message ${queuedMessage.id}`),
      });
    });
  });

  it("returns existing matching event immediately from /events/wait", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "system/manager/user_message",
        scope: threadScope(),
        data: { text: "A legacy note" },
      });
      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
        sequence: 2,
        type: "item/completed",
        data: { item: { type: "agentMessage", id: "msg-1", text: "Reply" } },
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/events/wait?type=item/completed&waitMs=1000`,
      );
      expect(response.status).toBe(200);
      const body = threadEventWaitResponseSchema.parse(
        await readJson(response),
      );
      expect(body.type).toBe("item/completed");
      expect(body.seq).toBe(2);
    });
  });

  it("returns 204 on timeout when no matching event exists", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        sequence: 1,
        type: "system/manager/user_message",
        scope: threadScope(),
        data: { text: "Unrelated event" },
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/events/wait?type=item/completed&waitMs=100`,
      );
      expect(response.status).toBe(204);
    });
  });

  it("respects afterSeq when waiting for events", async () => {
    await withTestHarness(async (harness) => {
      const { environment, thread } = seedThreadFixture(harness);

      seedEvent(harness.deps, {
        threadId: thread.id,
        environmentId: environment.id,
        providerThreadId: "provider-thread-1",
        scope: turnScope("turn-1"),
        sequence: 5,
        type: "item/completed",
        data: { item: { type: "agentMessage", id: "msg-1", text: "Reply" } },
      });

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/events/wait?type=item/completed&afterSeq=5&waitMs=100`,
      );
      expect(response.status).toBe(204);
    });
  });

  it("returns 404 for nonexistent thread on /events/wait", async () => {
    await withTestHarness(async (harness) => {
      const response = await harness.app.request(
        `/api/v1/threads/nonexistent-thread-id/events/wait?type=item/completed&waitMs=100`,
      );
      expect(response.status).toBe(404);
    });
  });

  it("rejects invalid event types on /events/wait", async () => {
    await withTestHarness(async (harness) => {
      const { thread } = seedThreadFixture(harness);

      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/events/wait?type=not-a-real-event&waitMs=100`,
      );
      expect(response.status).toBe(400);
      await expect(readJson(response)).resolves.toMatchObject({
        code: "invalid_request",
        message: "Invalid event type",
      });
    });
  });
});
