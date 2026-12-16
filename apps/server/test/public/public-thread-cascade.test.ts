import { archiveThread, getThread, markThreadDeleted } from "@bb/db";
import {
  threadCascadeListResponseSchema,
  threadChildSummaryResponseSchema,
} from "@bb/server-contract";
import { describe, expect, it, vi } from "vitest";
import { readJson } from "../helpers/json.js";
import {
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import {
  withTestHarness,
  startTestServer,
  type TestAppHarness,
} from "../helpers/test-app.js";
import { installServiceReader } from "../helpers/service-reader.js";
import {
  ThreadEdits,
  ThreadArchive,
  ThreadDeletion,
} from "@get-bb/plugin/thread-actions";
import { ThreadTree } from "@get-bb/plugin/thread-tree";

async function request(
  harness: TestAppHarness,
  path: string,
  method: string,
  body?: unknown,
) {
  const response = await harness.app.request(`/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await readJson(response) };
}

async function cascadeOf(
  harness: TestAppHarness,
  threadIds: string[],
  action: "archive" | "delete",
) {
  const { status, body } = await request(harness, "/threads/cascade", "POST", {
    threadIds,
    action,
  });
  expect(status).toBe(200);
  return Object.fromEntries(
    threadCascadeListResponseSchema
      .parse(body)
      .threads.map(({ threadId, cascadeThreadIds }) => [
        threadId,
        [...cascadeThreadIds].sort(),
      ]),
  );
}

function seedTree(harness: TestAppHarness) {
  const { host } = seedHostSession(harness.deps);
  const { project } = seedProjectWithSource(harness.deps, {
    hostId: host.id,
    path: "/tmp/public-thread-cascade",
  });
  const seed = (
    options: {
      parentThreadId?: string;
      lifecycleOwnerThreadId?: string;
      visibility?: "visible" | "hidden";
    } = {},
  ) => seedThread(harness.deps, { projectId: project.id, ...options });
  const root = seed();
  const child = seed({ parentThreadId: root.id });
  const grandchild = seed({ parentThreadId: child.id });
  const archivedChild = seed({ parentThreadId: root.id });
  const hiddenChild = seed({ parentThreadId: root.id, visibility: "hidden" });
  const helper = seed({ lifecycleOwnerThreadId: root.id });
  const other = seed();
  archiveThread(harness.db, harness.hub, archivedChild.id);
  return {
    root,
    child,
    grandchild,
    archivedChild,
    hiddenChild,
    helper,
    other,
  };
}

it("keeps edits, owner-first restoration and confirmed deletion on independent installed services", async () => {
  const server = await startTestServer();
  try {
    const {
      root,
      helper,
      child,
      grandchild,
      hiddenChild,
      archivedChild,
      other,
    } = seedTree(server);
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    const { client: edits } = await installServiceReader(
      server,
      "thread-editor",
      ThreadEdits,
      (c) => c.update(root.id, { title: "Draft" }),
    );
    const { client: archive } = await installServiceReader(
      server,
      "thread-archive",
      ThreadArchive,
      (c) => c.archive(root.id),
    );
    const { client: deletion, refused } = await installServiceReader(
      server,
      "thread-deletion",
      ThreadDeletion,
      (c) => c.delete(root.id, { childThreadsConfirmed: true }),
    );
    expect(refused).toContain("active plugin");
    expect(archive).not.toHaveProperty("delete");
    expect(edits).not.toHaveProperty("archive");
    expect(deletion).not.toHaveProperty("update");
    const legacy = server.pluginService.getApi("thread-editor")!.sdk.threads;
    const patch = vi.spyOn(legacy, "update");
    await expect(edits.update(root.id, {})).rejects.toThrow();
    await expect(
      Reflect.apply(edits.update, null, [
        root.id,
        { title: "Other", threadId: other.id },
      ]),
    ).rejects.toThrow();
    expect(patch).not.toHaveBeenCalled();
    const changed = await edits.update(child.id, {
      title: "New name",
      visibility: "hidden",
      parentNotifications: "stuck",
    });
    expect(changed).toMatchObject({
      title: "New name",
      visibility: "hidden",
      parentNotifications: "stuck",
      parentThreadId: root.id,
    });
    expect(changed).toEqual(await legacy.get({ threadId: child.id }));
    expect(patch).toHaveBeenCalledTimes(1);
    expect(
      await legacy.update({
        threadId: child.id,
        visibility: "visible",
        title: null,
      }),
    ).toMatchObject({ visibility: "visible", title: null });
    const unavailable = {
      sessionOptions: { notConfigured: true },
      title: "Skipped",
    };
    await expect(edits.update(child.id, unavailable)).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      legacy.update({ threadId: child.id, ...unavailable }),
    ).rejects.toMatchObject({ status: 400 });
    expect(getThread(server.db, child.id)?.title).toBeNull();
    await expect(
      edits.update(child.id, { sectionId: "missing" }),
    ).rejects.toMatchObject({ status: 404 });
    const request = vi.spyOn(
      server.pluginService.getApi("thread-deletion")!.sdk.threads,
      "delete",
    );
    await expect(
      Reflect.apply(deletion.delete, null, [root.id, {}]),
    ).rejects.toThrow();
    await expect(
      Reflect.apply(deletion.delete, null, [
        root.id,
        { childThreadsConfirmed: "false" },
      ]),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    await expect(
      deletion.delete(root.id, { childThreadsConfirmed: false }),
    ).rejects.toMatchObject({
      status: 409,
      code: "child_threads_confirmation_required",
    });
    expect(getThread(server.db, root.id)).toMatchObject({
      archivedAt: null,
      deletedAt: null,
    });
    const members = [
      root.id,
      child.id,
      hiddenChild.id,
      helper.id,
      grandchild.id,
    ];
    const result = await archive.archive(root.id);
    expect(result.archivedThreadIds.sort()).toEqual([...members].sort());
    expect(await legacy.archiveAll({ threadId: root.id })).toEqual({
      ok: true,
      archivedThreadIds: [],
    });
    await expect(archive.unarchive(helper.id)).rejects.toMatchObject({
      status: 409,
    });
    expect(await archive.unarchive(root.id)).toMatchObject({
      ok: true,
      progress: "complete",
    });
    expect(await legacy.unarchive({ threadId: helper.id })).toMatchObject({
      ok: true,
    });
    expect(await legacy.archive({ threadId: root.id })).toMatchObject({
      archivedThreadIds: expect.arrayContaining([root.id, helper.id]),
    });
    expect(
      await deletion.delete(root.id, { childThreadsConfirmed: true }),
    ).toEqual({ ok: true, progress: "complete" });
    expect(request).toHaveBeenCalledTimes(2);
    for (const id of [...members, archivedChild.id])
      expect(getThread(server.db, id)?.deletedAt).toBeTypeOf("number");
    expect(getThread(server.db, other.id)).toMatchObject({
      deletedAt: null,
      archivedAt: null,
    });
    await expect(archive.unarchive(root.id)).rejects.toMatchObject({
      status: 404,
    });
    await server.pluginService.setEnabled("thread-deletion", false);
    expect(() =>
      deletion.delete(other.id, { childThreadsConfirmed: false }),
    ).toThrow();
    expect(getThread(server.db, other.id)?.deletedAt).toBeNull();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await server.close();
  }
});

describe("POST /threads/cascade", () => {
  it("distinguishes parentage from lifecycle-owned cascades on an installed read-only client", async () => {
    const server = await startTestServer();
    try {
      const {
        root,
        child,
        grandchild,
        archivedChild,
        hiddenChild,
        helper,
        other,
      } = seedTree(server);
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      const pluginId = "thread-tree";
      const { client, refused } = await installServiceReader(
        server,
        pluginId,
        ThreadTree,
        (c) => c.ancestors([root.id]),
      );
      expect(refused).toContain("active plugin");
      expect(client).not.toHaveProperty("archive");
      expect(client).not.toHaveProperty("delete");
      expect(client).not.toHaveProperty("patch");
      const legacy = server.pluginService.getApi(pluginId)?.sdk.threads;
      if (!legacy) throw Error("Missing SDK");
      const leaf = [grandchild.id, "unknown", grandchild.id];
      const ancestors = await client.ancestors(leaf);
      expect(ancestors).toEqual(
        await legacy.experimental_listAncestors({ threadIds: leaf }),
      );
      expect(ancestors.threads).toEqual([
        { threadId: grandchild.id, ancestorIds: [child.id, root.id] },
      ]);
      const ids = [root.id, other.id];
      const defaults = await client.descendants(ids);
      expect(defaults).toEqual(
        await legacy.experimental_listDescendants({ threadIds: ids }),
      );
      expect(
        defaults.threads.find((row) => row.threadId === root.id)?.descendantIds,
      ).toEqual([child.id, grandchild.id]);
      const flags = { includeArchived: true, includeHidden: true };
      const expanded = await client.descendants(ids, flags);
      expect(expanded).toEqual(
        await legacy.experimental_listDescendants({ threadIds: ids, ...flags }),
      );
      expect(
        expanded.threads
          .find((row) => row.threadId === root.id)
          ?.descendantIds.sort(),
      ).toEqual(
        [child.id, grandchild.id, archivedChild.id, hiddenChild.id].sort(),
      );
      const summary = await client.childSummary(root.id);
      expect(summary).toEqual(await legacy.childSummary({ threadId: root.id }));
      expect(summary.unarchivedDescendantCount).toBe(3);
      for (const action of ["archive", "delete"] as const) {
        const impact = await client.cascade(ids, action);
        expect(impact).toEqual(
          await legacy.experimental_listCascade({ threadIds: ids, action }),
        );
        const expected = [child.id, grandchild.id, helper.id];
        if (action === "delete") expected.push(archivedChild.id);
        expect(
          impact.threads
            .find((row) => row.threadId === root.id)
            ?.cascadeThreadIds.sort(),
        ).toEqual(expected.sort());
      }
      expect(getThread(server.db, child.id)).toMatchObject({
        archivedAt: null,
        deletedAt: null,
      });
      await expect(client.ancestors([])).rejects.toThrow();
      await expect(
        client.cascade(Array<string>(201).fill(root.id), "delete"),
      ).rejects.toThrow();
      await expect(
        client.descendants(ids, {}, AbortSignal.abort()),
      ).rejects.toThrow();
      await expect(
        Reflect.apply(client.descendants, null, [ids, { threadIds: leaf }]),
      ).rejects.toThrow();
      await server.pluginService.setEnabled(pluginId, false);
      expect(() => client.childSummary(root.id)).toThrow();
    } finally {
      vi.unstubAllGlobals();
      await server.close();
    }
  });

  it("lists the visible threads archive and delete would also take, including lifecycle dependents", async () => {
    await withTestHarness(async (harness) => {
      const { root, child, grandchild, archivedChild, helper, other } =
        seedTree(harness);

      await expect(
        cascadeOf(harness, [root.id, other.id], "archive"),
      ).resolves.toEqual({
        [root.id]: [child.id, grandchild.id, helper.id].sort(),
        [other.id]: [],
      });
      await expect(
        cascadeOf(harness, [root.id, other.id], "delete"),
      ).resolves.toEqual({
        [root.id]: [
          child.id,
          grandchild.id,
          archivedChild.id,
          helper.id,
        ].sort(),
        [other.id]: [],
      });
    });
  });

  it("agrees with the archive confirmation count and with what archive-all archives", async () => {
    await withTestHarness(async (harness) => {
      const { root, hiddenChild } = seedTree(harness);
      const cascade = (await cascadeOf(harness, [root.id], "archive"))[root.id];

      const summary = await request(
        harness,
        `/threads/${root.id}/child-summary`,
        "GET",
      );
      expect(
        threadChildSummaryResponseSchema.parse(summary.body)
          .unarchivedDescendantCount,
      ).toBe(cascade?.length);

      const archived = await request(
        harness,
        `/threads/${root.id}/archive-all`,
        "POST",
      );
      expect(archived.status).toBe(200);
      const archivedIds = (
        archived.body as { archivedThreadIds: string[] }
      ).archivedThreadIds.filter(
        (id) => id !== root.id && id !== hiddenChild.id,
      );
      expect(archivedIds.sort()).toEqual(cascade);
    });
  });

  it("matches what delete removes", async () => {
    await withTestHarness(async (harness) => {
      const { root } = seedTree(harness);
      const cascade =
        (await cascadeOf(harness, [root.id], "delete"))[root.id] ?? [];

      const deleted = await request(harness, `/threads/${root.id}`, "DELETE", {
        childThreadsConfirmed: true,
      });
      expect(deleted.status).toBe(200);
      expect(cascade.length).toBeGreaterThan(0);
      for (const id of cascade) {
        expect(getThread(harness.db, id)?.deletedAt).not.toBeNull();
      }
    });
  });

  it("omits deleted and unknown threads and answers each id once", async () => {
    await withTestHarness(async (harness) => {
      const { root, other } = seedTree(harness);
      markThreadDeleted(harness.db, harness.hub, { threadId: other.id });

      const { body } = await request(harness, "/threads/cascade", "POST", {
        threadIds: [root.id, other.id, "thr_missing", root.id],
        action: "delete",
      });
      expect(
        threadCascadeListResponseSchema
          .parse(body)
          .threads.map((row) => row.threadId),
      ).toEqual([root.id]);
    });
  });

  it.each([
    ["no action", { threadIds: ["thr_a"] }],
    ["an unknown action", { threadIds: ["thr_a"], action: "pin" }],
    ["no ids", { threadIds: [], action: "archive" }],
    [
      "more than 200 ids",
      {
        threadIds: Array.from({ length: 201 }, (_, index) => `thr_${index}`),
        action: "archive",
      },
    ],
  ])("rejects a request with %s", async (_label, body) => {
    await withTestHarness(async (harness) => {
      const response = await request(harness, "/threads/cascade", "POST", body);
      expect(response.status).toBe(400);
    });
  });

  it("names threadIds when one thread is sent as threadId", async () => {
    await withTestHarness(async (harness) => {
      const { root } = seedTree(harness);
      const response = await request(harness, "/threads/cascade", "POST", {
        threadId: root.id,
        action: "archive",
      });
      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        code: "invalid_request",
        message:
          "threadIds is required: an array of 1 to 200 thread IDs, [id] for one thread",
      });
    });
  });
});
