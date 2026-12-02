import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { AbortError } from "p-retry";
import { describe, expect, it, vi } from "vitest";
import type { PendingInteractionCreate } from "@bb/domain";
import { HOST_ARTIFACT_MAX_BYTES } from "@bb/host-daemon-contract/protocol";
import { stagePromptAttachments } from "./command-handlers/prompt-attachments.js";
import {
  createServerClient,
  ServerResponseError,
  type FetchFn,
} from "./server-client.js";
import { ServerRouteResolver } from "./server-routes.js";

function createLogger() {
  return {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  };
}

function anchorRoutes(serverUrl: string, headers: Record<string, string> = {}) {
  const routes = new ServerRouteResolver({
    anchorUrl: serverUrl,
    anchorHeaders: headers,
    persisted: null,
    logger: createLogger(),
  });
  return {
    target: () => routes.active(),
    guardedDownloadTarget: () => routes.guardedDownloadTarget(),
    hasMachineCredential: () => routes.connectGate() !== null,
  };
}

function createInteractiveRequest(): PendingInteractionCreate {
  return {
    threadId: "thr_123",
    turnId: "turn_123",
    providerId: "codex",
    providerThreadId: "provider-thread-123",
    providerRequestId: "request-123",
    payload: {
      kind: "approval",
      subject: {
        kind: "command",
        itemId: "item-123",
        command: "git push",
        cwd: "/tmp/project",
        actions: [],
        sessionGrant: null,
      },
      reason: "Needs approval",
      availableDecisions: ["allow_once", "deny"],
    },
  };
}

async function readText(source: AsyncIterable<Uint8Array>): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of source) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

describe("createServerClient", () => {
  it("narrows a protocol update retry request from error details", async () => {
    const fetchFn = vi.fn<FetchFn>(async () =>
      Response.json(
        {
          code: "protocol_version_mismatch",
          details: { retryUpdate: true },
          message: "protocol mismatch",
        },
        { status: 400 },
      ),
    );
    const client = createServerClient({
      fetchFn,
      getSessionId: () => "session-1",
      hostKey: "host-key",
      logger: createLogger(),
      ...anchorRoutes("https://bb.example.test"),
    });

    const result = client.openSession({
      hostId: "host-1",
      hostName: "Host",
      dataDir: "/tmp/bb",
      instanceId: "instance-1",
      localApiPort: null,
      turnCommandThreadIds: [],
      activeThreads: [],
      openThreadWork: [],
      undeliveredEventThreadIds: [],
      loadedEnvironments: [],
    });

    await expect(result).rejects.toMatchObject({
      code: "protocol_version_mismatch",
      protocolUpdateRetryRequested: true,
    });
  });

  it.each([
    {
      name: "with headers",
      details: {
        serverUrl: "https://studio.example.test",
        toHostName: "studio",
        movedAt: 1_700_000_000_000,
        headers: { "x-bb-connect-machine": "bbcm_new" },
      },
      expected: {
        serverUrl: "https://studio.example.test",
        toHostName: "studio",
        movedAt: 1_700_000_000_000,
        headers: { "x-bb-connect-machine": "bbcm_new" },
      },
    },
    {
      name: "from the moved responder",
      details: {
        serverUrl: "http://192.168.1.20:38886",
        toHostName: "studio",
        movedAt: 1_700_000_000_000,
      },
      expected: {
        serverUrl: "http://192.168.1.20:38886",
        toHostName: "studio",
        movedAt: 1_700_000_000_000,
      },
    },
    {
      name: "without a server URL",
      details: { toHostName: "studio", movedAt: 1_700_000_000_000 },
      expected: null,
    },
  ])(
    "preserves 410 server_moved details $name",
    async ({ details, expected }) => {
      const fetchFn = vi.fn<FetchFn>(async () =>
        Response.json(
          {
            code: "server_moved",
            message: "This bb server moved to studio",
            details,
          },
          { status: 410 },
        ),
      );
      const client = createServerClient({
        fetchFn,
        getSessionId: () => "session-1",
        hostKey: "host-key",
        logger: createLogger(),
        ...anchorRoutes("http://old-server.example.test:38886"),
      });

      await expect(
        client.openSession({
          hostId: "host-1",
          hostName: "Host",
          dataDir: "/tmp/bb",
          instanceId: "instance-1",
          localApiPort: null,
          turnCommandThreadIds: [],
          activeThreads: [],
          openThreadWork: [],
          undeliveredEventThreadIds: [],
          loadedEnvironments: [],
        }),
      ).rejects.toMatchObject({
        status: 410,
        code: "server_moved",
        retryable: false,
        serverMoved: expected,
      });
    },
  );

  it.each([
    {
      serverHeaders: { "x-bb-connect-machine": "bbcm_machine" },
      hasMachineCredential: true,
    },
    { serverHeaders: undefined, hasMachineCredential: false },
  ])(
    "reports live machine-credential capability as $hasMachineCredential",
    async ({ serverHeaders, hasMachineCredential }) => {
      const fetchFn = vi.fn<FetchFn>(async (_input, init) => {
        expect(JSON.parse(String(init?.body))).toMatchObject({
          hasMachineCredential,
          localApiPort: 38_888,
        });
        return Response.json(
          {
            sessionId: "session-1",
            machineEnvironment: { revision: 0, entries: [] },
            idleProviderSessionTimeoutMinutes: 30,
            heartbeatIntervalMs: 5_000,
            leaseTimeoutMs: 30_000,
            reconnectGraceMs: 30_000,
            endedInteractiveRequests: [],
            serverRoutes: { serverId: "srv_test", routes: [] },
          },
          { status: 201 },
        );
      });
      const client = createServerClient({
        fetchFn,
        getSessionId: () => "session-1",
        hostKey: "host-key",
        logger: createLogger(),
        ...anchorRoutes("https://bb.example.test", serverHeaders ?? {}),
      });

      await client.openSession({
        hostId: "host-1",
        hostName: "Host",
        dataDir: "/tmp/bb",
        instanceId: "instance-1",
        localApiPort: 38_888,
        turnCommandThreadIds: [],
        activeThreads: [],
        openThreadWork: [],
        undeliveredEventThreadIds: [],
        loadedEnvironments: [],
      });
      expect(fetchFn).toHaveBeenCalledOnce();
    },
  );

  it("refuses to fetch project attachments over insecure non-loopback HTTP", async () => {
    const fetchFn = vi.fn<FetchFn>();
    const client = createServerClient({
      fetchFn,
      getSessionId: () => "session-1",
      hostKey: "host-key",
      logger: createLogger(),
      ...anchorRoutes("http://bb.example.test"),
    });

    await expect(
      client.fetchProjectAttachment({
        maxBytes: 25,
        projectId: "project-1",
        threadId: "thread-1",
        path: "network-tab.har",
      }),
    ).rejects.toBeInstanceOf(AbortError);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("fetches decoded project attachment bytes without applying the encoded length", async () => {
    const fetchFn = vi.fn<FetchFn>(async (input) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe("/internal/session/project-attachment-content");
      expect(url.searchParams.get("sessionId")).toBe("session-1");
      expect(url.searchParams.get("threadId")).toBe("thread-1");
      expect(url.searchParams.get("projectId")).toBe("project-1");
      expect(url.searchParams.get("path")).toBe("network-tab.har");
      return new Response("attachment-body", {
        headers: {
          "content-encoding": "gzip",
          "content-length": "33",
          "content-type": "application/octet-stream",
        },
        status: 200,
      });
    });
    const client = createServerClient({
      fetchFn,
      getSessionId: () => "session-1",
      hostKey: "host-key",
      logger: createLogger(),
      ...anchorRoutes("https://bb.example.test"),
    });

    const attachment = await client.fetchProjectAttachment({
      maxBytes: 40,
      projectId: "project-1",
      threadId: "thread-1",
      path: "network-tab.har",
    });

    expect(attachment.sizeBytes).toBeNull();
    await expect(readText(attachment.content)).resolves.toBe("attachment-body");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("fetches a skill tree manifest and requested content over authenticated LAN HTTP", async () => {
    const treeHash = "a".repeat(64);
    const manifest = {
      treeHash,
      files: [
        { path: "SKILL.md", mode: 0o644, sizeBytes: 4, sha256: "c".repeat(64) },
      ],
    };
    const fetchFn = vi.fn<FetchFn>(async (input, init) => {
      const url = new URL(String(input));
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer host-key",
      );
      expect(new Headers(init?.headers).get("x-bb-connect-machine")).toBeNull();
      if (url.pathname === `/internal/skills/tree/${treeHash}`) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      expect(url.pathname).toBe(`/internal/skills/tree/${treeHash}/content`);
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({ paths: ["SKILL.md"] });
      return new Response("tree", { status: 200 });
    });
    const client = createServerClient({
      fetchFn,
      getSessionId: () => "session-1",
      hostKey: "host-key",
      logger: createLogger(),
      ...anchorRoutes("http://192.168.1.10:3000"),
    });

    await expect(client.fetchSkillTreeManifest(treeHash)).resolves.toEqual(
      manifest,
    );
    await expect(
      readText(await client.fetchSkillTreeContent(treeHash, ["SKILL.md"])),
    ).resolves.toBe("tree");
  });

  it("rejects oversized host artifacts before fetching them", async () => {
    const fetchFn = vi.fn<FetchFn>();
    const client = createServerClient({
      fetchFn,
      getSessionId: () => "session-1",
      hostKey: "host-key",
      logger: createLogger(),
      ...anchorRoutes("https://bb.example.test"),
    });

    await expect(
      client.fetchPluginHostArtifact({
        pluginId: "fixture",
        digest: "a".repeat(64),
        expectedByteLength: HOST_ARTIFACT_MAX_BYTES + 1,
      }),
    ).rejects.toThrow(/exceeds the .* byte limit/u);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("adds the connect machine credential to internal HTTP requests", async () => {
    const treeHash = "b".repeat(64);
    const fetchFn = vi.fn<FetchFn>(async (_input, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer host-key");
      expect(headers.get("x-bb-connect-machine")).toBe("bbcm_machine");
      return new Response(JSON.stringify({ treeHash, files: [] }), {
        status: 200,
      });
    });
    const client = createServerClient({
      fetchFn,
      getSessionId: () => "session-1",
      hostKey: "host-key",
      logger: createLogger(),
      ...anchorRoutes("https://bb.example.test", {
        "x-bb-connect-machine": "bbcm_machine",
      }),
    });

    await client.fetchSkillTreeManifest(treeHash);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("rejects a project attachment whose declared length differs before reading it", async () => {
    const cancel = vi.fn();
    const fetchFn = vi.fn<FetchFn>(
      async () =>
        new Response(new ReadableStream({ cancel }), {
          headers: { "content-length": "9" },
          status: 200,
        }),
    );
    const client = createServerClient({
      fetchFn,
      getSessionId: () => "session-1",
      hostKey: "host-key",
      logger: createLogger(),
      ...anchorRoutes("https://bb.example.test"),
    });

    await expect(
      client.fetchProjectAttachment({
        expectedSizeBytes: 4,
        maxBytes: 25,
        projectId: "project-1",
        threadId: "thread-1",
        path: "network-tab.har",
      }),
    ).rejects.toThrow("Project attachment size mismatch");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([
    {
      caseName: "missing body",
      body: null,
      headers: { "content-length": "12" },
    },
    {
      caseName: "short body",
      body: "abc",
      headers: { "content-length": "12" },
    },
    { caseName: "empty image", body: null, headers: { "content-length": "0" } },
  ])(
    "rejects incomplete project image downloads ($caseName)",
    async ({ body, headers }) => {
      const root = await mkdtemp(path.join(tmpdir(), "bb-test-image-"));
      const threadDir = path.join(root, "thread-1");
      try {
        const client = createServerClient({
          fetchFn: async () => new Response(body, { status: 200, headers }),
          getSessionId: () => "session-1",
          hostKey: "host-key",
          logger: createLogger(),
          ...anchorRoutes("https://bb.example.test"),
        });
        const result = stagePromptAttachments({
          fetchProjectAttachment: client.fetchProjectAttachment,
          input: [{ type: "localImage", path: "capture.png" }],
          projectId: "project-1",
          requestId: "creq_23456789ab",
          threadId: "thread-1",
          threadStorageRootPath: root,
        });

        await expect(
          result.then(async () => ({
            publishedBytes: (
              await stat(path.join(threadDir, "Attachments", "capture.png"))
            ).size,
          })),
        ).rejects.toMatchObject({ code: "attachment_unavailable" });
        await expect(readdir(threadDir)).resolves.toEqual([]);
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
  );

  it("fetches project attachment bytes over loopback HTTP", async () => {
    const fetchFn = vi.fn<FetchFn>(async (input) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe("/internal/session/project-attachment-content");
      return new Response("loopback-body", {
        status: 200,
      });
    });
    const client = createServerClient({
      fetchFn,
      getSessionId: () => "session-1",
      hostKey: "host-key",
      logger: createLogger(),
      ...anchorRoutes("http://127.0.0.1:3334"),
    });

    const attachment = await client.fetchProjectAttachment({
      maxBytes: 25,
      projectId: "project-1",
      threadId: "thread-1",
      path: "network-tab.har",
    });

    await expect(readText(attachment.content)).resolves.toBe("loopback-body");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("returns accepted event mappings when posting events", async () => {
    const fetchFn = vi.fn<FetchFn>(async (input, init) => {
      expect(String(input)).toContain("/internal/session/events");
      expect(JSON.parse(String(init?.body))).toEqual({
        sessionId: "session-1",
        eventGroups: [
          {
            threadId: "thr_123",
            events: [
              {
                type: "turn/started",
                threadId: "thr_123",
                providerThreadId: "provider-thread",
                scope: { kind: "turn", turnId: "turn-1" },
              },
            ],
          },
        ],
      });
      return new Response(
        JSON.stringify({
          acceptedEvents: [
            {
              eventIndex: 0,
              sequence: 6,
              threadId: "thr_123",
            },
          ],
          rejectedEvents: [],
        }),
        {
          headers: {
            "content-type": "application/json",
          },
          status: 200,
        },
      );
    });
    const client = createServerClient({
      fetchFn,
      getSessionId: () => "session-1",
      hostKey: "host-key",
      logger: createLogger(),
      ...anchorRoutes("https://bb.example.test"),
    });

    await expect(
      client.postEvents([
        {
          threadId: "thr_123",
          event: {
            type: "turn/started",
            threadId: "thr_123",
            providerThreadId: "provider-thread",
            scope: { kind: "turn", turnId: "turn-1" },
          },
        },
      ]),
    ).resolves.toEqual({
      acceptedEvents: [
        {
          eventIndex: 0,
          sequence: 6,
          threadId: "thr_123",
        },
      ],
      rejectedEvents: [],
    });
  });

  it("retries retryable interactive request registration responses after the attempt hook", async () => {
    let calls = 0;
    const fetchFn = vi.fn<FetchFn>(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            code: "turn_start_not_ready",
            message:
              "Turn start has not been stored yet; retry interactive request registration",
            retryable: true,
          }),
          {
            headers: {
              "content-type": "application/json",
            },
            status: 503,
          },
        );
      }

      return new Response(
        JSON.stringify({
          outcome: "created",
          interactionId: "pint_123",
          status: "pending",
        }),
        {
          headers: {
            "content-type": "application/json",
          },
          status: 200,
        },
      );
    });
    const beforeAttempt = vi.fn(async () => undefined);
    const logger = createLogger();
    const client = createServerClient({
      beforeInteractiveRequestRegistrationAttempt: beforeAttempt,
      fetchFn,
      getSessionId: () => "session-1",
      hostKey: "host-key",
      logger,
      ...anchorRoutes("https://bb.example.test"),
    });

    await expect(
      client.registerInteractiveRequest(createInteractiveRequest()),
    ).resolves.toEqual({
      outcome: "created",
      interactionId: "pint_123",
      status: "pending",
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(beforeAttempt).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        attempt: 1,
        retriesLeft: expect.any(Number),
      }),
      "interactive request registration failed, retrying",
    );
  });

  it("does not retry non-retryable 503 interactive request registration responses", async () => {
    const fetchFn = vi.fn<FetchFn>(
      async () =>
        new Response(
          JSON.stringify({
            code: "maintenance",
            message: "Registration is disabled for this session",
            retryable: false,
          }),
          {
            headers: {
              "content-type": "application/json",
            },
            status: 503,
          },
        ),
    );
    const logger = createLogger();
    const client = createServerClient({
      fetchFn,
      getSessionId: () => "session-1",
      hostKey: "host-key",
      logger,
      ...anchorRoutes("https://bb.example.test"),
    });

    const result = client.registerInteractiveRequest(
      createInteractiveRequest(),
    );

    await expect(result).rejects.toBeInstanceOf(ServerResponseError);
    await expect(result).rejects.toMatchObject({
      code: "maintenance",
      retryable: false,
      status: 503,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe("dynamic tool cancellation", () => {
  it("passes cancellation to the tool-call HTTP transport", async () => {
    const controller = new AbortController();
    let transportSignal: AbortSignal | null | undefined;
    const fetchFn = vi.fn<FetchFn>(async (_input, init) => {
      transportSignal = init?.signal;
      return Response.json({ success: true, contentItems: [] });
    });
    const client = createServerClient({
      fetchFn,
      getSessionId: () => "session-1",
      hostKey: "key",
      logger: createLogger(),
      ...anchorRoutes("http://localhost"),
    });
    await client.callTool(
      {
        requestId: 1,
        threadId: "thread",
        providerThreadId: "provider-thread",
        turnId: "turn",
        callId: "call",
        tool: "question",
      },
      controller.signal,
    );
    controller.abort();
    expect(transportSignal?.aborted).toBe(true);
    expect(
      JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body)),
    ).not.toHaveProperty("signal");
  });
});
