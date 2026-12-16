import { turnScope } from "@bb/domain";
import { eq } from "drizzle-orm";
import {
  EnvironmentDirectory,
  HostDirectory,
  ThreadLocation,
} from "@get-bb/plugin/locations";
import {
  insertEvents,
  hosts,
  environments,
  updateHost,
  archiveThread,
  createThreadSection,
} from "@bb/db";
import {
  ThreadOverview,
  WorkspaceActivity,
  ThreadDirectory,
  ThreadSearch,
  ThreadMarkers,
} from "@get-bb/plugin/thread-directory";
import { it, vi, expect } from "vitest";
import {
  seedEnvironment,
  seedHost,
  seedThreadFixture,
  seedThread,
} from "../helpers/seed.js";
import { installServiceReader } from "../helpers/service-reader.js";
import { startTestServer } from "../helpers/test-app.js";

async function fixture(status: "active" | "idle" = "idle") {
  const server = await startTestServer();
  server.pluginService.bindSdk({ baseUrl: server.baseUrl });
  const { thread, project, environment, host } = seedThreadFixture(server, {
    thread: { title: "Orchard plan", status },
  });
  const peer = (title: string) =>
    seedThread(server.deps, { title, projectId: project.id });
  return { server, thread, project, environment, host, peer };
}

it("keeps thread summaries, child rows and todos distinct from workspace attention", async () => {
  const { server, thread, project } = await fixture("active");
  try {
    const projectId = project.id;
    const threadId = thread.id;
    const { client, refused } = await installServiceReader(
      server,
      "overview",
      ThreadOverview,
      (c) => c.get(threadId),
    );
    const { client: activity } = await installServiceReader(
      server,
      "activity",
      WorkspaceActivity,
      (c) => c.attention(),
    );
    expect(refused).toContain("active plugin");
    expect(client).not.toHaveProperty("markRead");
    expect(activity).not.toHaveProperty("get");
    const legacy = server.pluginService.getApi("overview")!.sdk;
    expect(await client.get()).toEqual({
      thread: null,
      project: null,
      pendingTodos: null,
      childThreads: null,
    });
    expect(await client.get("missing", { projectId })).toMatchObject({
      thread: null,
      project: { id: projectId },
      pendingTodos: null,
      childThreads: null,
    });
    expect(await client.get(threadId, { projectId: "missing" })).toMatchObject({
      thread: { id: threadId },
      project: null,
      childThreads: [],
    });
    await legacy.threads.markRead({ threadId });
    expect(await activity.attention()).toEqual({ hasAttention: false });
    const child = seedThread(server.deps, {
      projectId,
      parentThreadId: threadId,
      status: "idle",
    });
    await legacy.threads.markUnread({ threadId: child.id });
    const providerThreadId = "overview-provider";
    insertEvents(server.db, server.hub, [
      {
        threadId,
        sequence: 1,
        type: "item/completed",
        scope: turnScope("overview-turn"),
        providerThreadId,
        itemId: "steps",
        itemKind: "planSteps",
        parentToolCallId: null,
        data: JSON.stringify({
          providerThreadId,
          item: {
            type: "planSteps",
            id: "steps",
            status: "completed",
            steps: [
              { step: "Review", status: "active" },
              { step: "Write docs", status: "pending" },
            ],
          },
        }),
      },
    ]);
    const read = await client.get(threadId, { projectId });
    expect(read).toEqual(await legacy.status.get({ threadId, projectId }));
    expect(read.thread).not.toHaveProperty("failedTurn");
    expect(read.childThreads?.map((c) => c.id)).toEqual([child.id]);
    expect(read.pendingTodos?.items.map((item) => item.text)).toEqual([
      "Review",
      "Write docs",
    ]);
    expect(await activity.attention()).toEqual({ hasAttention: true });
    expect(await activity.quitPrompt()).toEqual({
      confirmDesktopQuit: true,
      runningAgentCount: 1,
    });
    expect(await activity.quitPrompt()).toEqual(
      await legacy.system.quitStatus(),
    );
    await expect(
      client.get(threadId, {}, AbortSignal.abort()),
    ).rejects.toThrow();
    await server.pluginService.setEnabled("overview", false);
    expect(() => client.get(threadId)).toThrow();
    expect(await activity.attention()).toEqual(await legacy.system.attention());
  } finally {
    vi.unstubAllGlobals();
    await server.close();
  }
});

it("keeps expanded placement, removed machines and held environments separate from lifecycle controls", async () => {
  const { server, thread, environment, project, host, peer } = await fixture();
  try {
    const threadId = thread.id;
    const { client: places, refused } = await installServiceReader(
      server,
      "placement",
      ThreadLocation,
      (c) => c.get(threadId, ["host"]),
    );
    const { client: machines } = await installServiceReader(
      server,
      "host-info",
      HostDirectory,
      (c) => c.list(),
    );
    const { client: workspaces } = await installServiceReader(
      server,
      "env-info",
      EnvironmentDirectory,
      (c) => c.get(environment.id),
    );
    expect(refused).toContain("active plugin");
    expect(machines).not.toHaveProperty("experimental_getEnrollmentCommand");
    expect(workspaces).not.toHaveProperty("delete");
    expect(places).not.toHaveProperty("list");
    const legacy = server.pluginService.getApi("placement")!.sdk;
    expect(await machines.list()).toEqual(await legacy.hosts.list());
    expect(await machines.get(host.id)).toEqual(
      await legacy.hosts.get({ hostId: host.id }),
    );
    expect(await machines.list({ ownerThreadId: threadId })).toEqual([]);
    const creating = seedHost(server.deps, { name: "Starting runner" });
    server.db
      .update(hosts)
      .set({ phase: "creating", ownerThreadId: threadId })
      .where(eq(hosts.id, creating.id))
      .run();
    expect(await machines.list({ ownerThreadId: threadId })).toEqual([]);
    const starting = { ownerThreadId: threadId, includeCreating: true };
    expect(await machines.list(starting)).toEqual(
      await legacy.hosts.list(starting),
    );
    expect(await machines.list(starting)).toMatchObject([
      { id: creating.id, lifecycle: { phase: "creating" } },
    ]);
    const both = ["environment", "host"] as const;
    const complete = await places.get(threadId, both);
    expect(complete).toEqual(
      await legacy.threads.get({ threadId, include: "environment,host" }),
    );
    expect(complete.environment?.id).toBe(environment.id);
    expect(complete.host?.id).toBe(host.id);
    expect(complete.host).not.toHaveProperty("threadStorageRootPath");
    expect(await places.get(threadId, ["host"])).not.toHaveProperty(
      "environment",
    );
    expect(await places.get(threadId, ["environment"])).not.toHaveProperty(
      "host",
    );
    expect(await places.get(peer("No workspace").id, both)).toMatchObject({
      host: null,
      environment: null,
      environmentHostName: null,
    });
    await expect(
      Reflect.apply(places.get, null, [threadId, ["host,environment"]]),
    ).rejects.toThrow();
    const ids = { hostId: host.id, projectId: project.id };
    const held = seedEnvironment(server.deps, {
      ...ids,
      path: "/tmp/held-work",
      environmentProviderId: "worktree",
      environmentProviderInstanceKey: "held-work",
    });
    server.db
      .update(environments)
      .set({ heldBy: "plugin:env-info" })
      .where(eq(environments.id, held.id))
      .run();
    const filter = {
      ...ids,
      heldBy: "plugin:env-info" as const,
      status: "ready" as const,
      limit: 5,
    };
    expect(await workspaces.list(filter)).toEqual(
      await legacy.environments.list(filter),
    );
    expect(await workspaces.list(filter)).toMatchObject([
      { id: held.id, heldBy: "plugin:env-info" },
    ]);
    expect(await workspaces.list({ ...filter, offset: 1 })).toEqual([]);
    expect(await workspaces.get(held.id)).toEqual(
      await legacy.environments.get({ environmentId: held.id }),
    );
    await expect(workspaces.list({ ...filter, limit: 0 })).rejects.toThrow();
    await expect(
      workspaces.get(environment.id, AbortSignal.abort()),
    ).rejects.toThrow();
    const removed = seedHost(server.deps, { name: "Former runner" });
    const gone = seedEnvironment(server.deps, {
      ...ids,
      hostId: removed.id,
      status: "destroyed",
      path: "/tmp/old-work",
    });
    const leftover = seedThread(server.deps, {
      projectId: project.id,
      environmentId: gone.id,
    });
    updateHost(server.db, server.hub, removed.id, {
      phase: "destroyed",
      destroyedAt: 1000,
    });
    await expect(machines.get(removed.id)).rejects.toMatchObject({
      status: 404,
    });
    expect(
      await machines.get(removed.id, { includeRemoved: true }),
    ).toMatchObject({
      id: removed.id,
      name: "Former runner",
      status: "disconnected",
      connectMachineId: null,
      threadStorageRootPath: null,
    });
    expect(await workspaces.list({ hostId: removed.id, limit: 1 })).toEqual([]);
    expect(
      await workspaces.list({
        hostId: removed.id,
        status: "destroyed",
        limit: 1,
      }),
    ).toMatchObject([{ id: gone.id, hostLifecycle: "removed" }]);
    expect(await places.get(leftover.id, both)).toMatchObject({
      host: null,
      environmentHostName: "Former runner",
      environment: { id: gone.id },
    });
    await server.pluginService.setEnabled("host-info", false);
    expect(() => machines.list()).toThrow();
    expect((await workspaces.get(environment.id)).id).toBe(environment.id);
  } finally {
    vi.unstubAllGlobals();
    await server.close();
  }
});

it("keeps list filters, capacity, grouped counts and mentions distinct from message search", async () => {
  const { server, thread, project, environment, host, peer } = await fixture();
  try {
    const projectId = project.id;
    const hidden = seedThread(server.deps, {
      title: "Orchard hidden",
      projectId,
      environmentId: environment.id,
      parentThreadId: thread.id,
      status: "active",
      visibility: "hidden",
    });
    const past = peer("Orchard archived");
    archiveThread(server.db, server.deps.hub, past.id);
    const { client: dir, refused } = await installServiceReader(
      server,
      "directory",
      ThreadDirectory,
      (c) => c.list({ limit: 10 }),
    );
    expect(refused).toContain("active plugin");
    expect(dir).not.toHaveProperty("search");
    expect(dir).not.toHaveProperty("pin");
    const { client: search } = await installServiceReader(
      server,
      "snippets",
      ThreadSearch,
      (c) => c.search({ query: "Orchard" }),
    );
    const threads = server.pluginService.getApi("directory")!.sdk.threads;
    expect(await dir.get(thread.id)).toEqual(
      await threads.get({ threadId: thread.id }),
    );
    const visible = await dir.list({ limit: 10, projectId, archived: false });
    expect(visible.map((x) => x.id)).toEqual([thread.id]);
    expect(visible[0]).toMatchObject({
      environmentHostId: host.id,
      environmentId: environment.id,
    });
    const children = {
      limit: 10,
      threadIds: [hidden.id, thread.id],
      parentThreadId: thread.id,
      includeHidden: true,
      hostId: host.id,
    };
    expect(await dir.list(children)).toEqual(await threads.list(children));
    expect((await dir.list(children)).map((x) => x.id)).toEqual([hidden.id]);
    expect(
      await dir.list({ limit: 1, offset: 1, includeHidden: true }),
    ).toEqual(await threads.list({ limit: 1, offset: 1, includeHidden: true }));
    expect(await dir.list({ limit: 10, threadIds: [] })).toEqual([]);
    const list = vi.spyOn(threads, "list");
    await expect(
      dir.list({ limit: 10, threadIds: [thread.id + "," + hidden.id] }),
    ).rejects.toThrow();
    await expect(
      dir.list({ limit: 10, threadIds: Array(201).fill(thread.id) }),
    ).rejects.toThrow();
    await expect(
      dir.list({ limit: 10 }, AbortSignal.abort()),
    ).rejects.toThrow();
    expect(list).not.toHaveBeenCalled();
    await expect(
      dir.list({ limit: 10, sectionId: "s", unsectioned: true }),
    ).rejects.toMatchObject({ status: 400 });
    expect(await dir.count({ projectId })).toEqual({ total: 1 });
    const group = {
      projectId,
      includeHidden: true,
      includeArchived: true,
      groupBy: "host" as const,
    };
    const grouped = await dir.count(group);
    expect(grouped).toEqual(await threads.count(group));
    expect(grouped.total).toBe(3);
    expect(grouped.groups).toEqual(
      expect.arrayContaining([
        { key: host.id, count: 2 },
        { key: null, count: 1 },
      ]),
    );
    expect(await dir.count({ ...group, parentThreadId: "none" })).toMatchObject(
      { total: 2 },
    );
    expect(await dir.running()).toEqual(await threads.listRunning());
    expect(await dir.running()).toEqual([{ id: hidden.id, hostId: host.id }]);
    const threadIds = [thread.id, thread.id];
    expect(await dir.mentions(threadIds)).toEqual(
      await threads.resolveMentions({ threadIds }),
    );
    expect(await dir.mentions(threadIds)).toMatchObject([
      { threadId: thread.id, projectId },
    ]);
    await expect(dir.mentions(Array(33).fill(thread.id))).rejects.toThrow();
    const input = { query: "Orchard", limitPerGroup: 3 };
    const matches = await search.search(input);
    expect(matches).toEqual(await threads.search(input));
    expect(matches.active.results.map((x) => x.thread.id)).toEqual([thread.id]);
    expect(matches.archived.results.map((x) => x.thread.id)).toEqual([past.id]);
    expect(
      matches.active.results[0]?.matches[0]?.highlightRanges,
    ).toContainEqual({ start: 0, end: 7 });
    await server.pluginService.setEnabled("snippets", false);
    expect(() => search.search(input)).toThrow();
    expect(await dir.count({ projectId })).toEqual({ total: 1 });
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await server.close();
  }
});

it("preserves expanded project rows, root cursors and pinned trees across marker changes", async () => {
  const { server, thread, peer } = await fixture();
  try {
    const { client: dir } = await installServiceReader(
      server,
      "directory",
      ThreadDirectory,
      (c) => c.sidebar(),
    );
    const { client: marks, refused } = await installServiceReader(
      server,
      "markers",
      ThreadMarkers,
      (c) => c.pin(thread.id),
    );
    expect(refused).toContain("active plugin");
    expect(marks).not.toHaveProperty("list");
    const { threads, projects } = server.pluginService.getApi("markers")!.sdk;
    const second = peer("Second");
    const third = peer("Third");
    const fourth = peer("Fourth");
    const child = seedThread(server.deps, {
      title: "Child",
      projectId: thread.projectId,
      parentThreadId: thread.id,
    });
    const section = createThreadSection(server.db, server.deps.hub, {
      name: "Read later",
    }).section;
    await threads.update({ threadId: second.id, sectionId: section.id });
    expect(
      (await dir.page({ sectionId: section.id })).threads.map((x) => x.id),
    ).toEqual([second.id]);
    const read = await marks.markRead(thread.id);
    expect(read.lastReadAt).toBeTypeOf("number");
    expect(read).toEqual(await threads.get({ threadId: thread.id }));
    expect(await marks.markUnread(thread.id)).toMatchObject({
      lastReadAt: null,
      latestAttentionAt: thread.latestAttentionAt,
    });
    const pin = vi.spyOn(threads, "pin");
    const pinned = await marks.pin(thread.id);
    expect(pinned.pinnedAt).toBeTypeOf("number");
    expect(pin).toHaveBeenCalledTimes(1);
    expect(await threads.pin({ threadId: thread.id })).toEqual(pinned);
    await marks.pin(second.id);
    await marks.pin(third.id);
    const position = { previousThreadId: null, nextThreadId: third.id };
    await expect(
      marks.reorderPinned(thread.id, { ...position, nextThreadId: fourth.id }),
    ).rejects.toMatchObject({ status: 409 });
    const moved = await marks.reorderPinned(thread.id, position);
    expect(moved.map((x) => x.id)).toEqual([thread.id, third.id, second.id]);
    expect(await marks.unpin(second.id)).toMatchObject({ pinnedAt: null });
    await threads.unpin({ threadId: third.id });
    const all = await dir.projects({ includePersonal: true });
    expect(all).toEqual(
      await projects.list({ include: "threads", includePersonal: true }),
    );
    expect(all.some((p) => p.kind === "personal")).toBe(true);
    expect(all.find((p) => p.id === thread.projectId)?.threads).toHaveLength(5);
    expect(await dir.sidebar()).toEqual(await projects.sidebarBootstrap());
    const input = { view: "compact", attention: "ids", limit: 1 } as const;
    const first = await dir.sidebar(input);
    expect(first).toEqual(await projects.sidebarBootstrap(input));
    expect(first.page?.attention?.unreadThreadIds).toContain(thread.id);
    const ids = first.projects.flatMap((p) => p.threads.map((x) => x.id));
    expect(ids).toHaveLength(3);
    expect(ids).toEqual(expect.arrayContaining([thread.id, child.id]));
    const cursor = first.page?.nextCursor;
    if (!cursor) throw Error("Expected next root");
    const rest = await dir.page({ cursor });
    expect(rest).toEqual(await threads.sidebarPage({ cursor }));
    expect(rest.nextCursor).toBeNull();
    expect(new Set([...ids, ...rest.threads.map((x) => x.id)])).toEqual(
      new Set([thread.id, child.id, second.id, third.id, fourth.id]),
    );
    await expect(dir.page({ cursor: "invalid" })).rejects.toMatchObject({
      status: 400,
    });
    await server.pluginService.setEnabled("markers", false);
    expect(() => marks.unpin(thread.id)).toThrow();
    expect((await dir.get(thread.id)).pinnedAt).toBe(pinned.pinnedAt);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await server.close();
  }
});
