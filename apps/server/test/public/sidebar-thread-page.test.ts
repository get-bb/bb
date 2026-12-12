import { createUserQuestionPayload } from "../helpers/pending-interactions.js";
import {
  createPendingInteraction,
  createThread,
  createThreadSection,
  getOwnerUserId,
  threads,
} from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import {
  sidebarBootstrapResponseSchema,
  sidebarThreadPageResponseSchema,
} from "@bb/server-contract";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { withTestHarness } from "../helpers/test-app.js";

it("loads one page of visible roots plus all pinned trees without cutting apart a tree", async () => {
  await withTestHarness(async ({ app, db, deps }) => {
    const section = createThreadSection(db, deps.hub, {
      name: "Later",
    }).section;
    function seed(
      input: Omit<
        Parameters<typeof createThread>[2],
        "projectId" | "providerId" | "createdByUserId"
      > = {},
    ) {
      const thread = createThread(db, deps.hub, {
        projectId: PERSONAL_PROJECT_ID,
        providerId: "codex",
        status: "idle",
        createdByUserId: getOwnerUserId(db),
        ...input,
      });
      db.update(threads)
        .set({
          createdAt: 1000,
          latestAttentionAt: 1000,
          lastReadAt: 1000,
        })
        .where(eq(threads.id, thread.id))
        .run();
      return thread;
    }
    const tied = Array.from({ length: 54 }, () =>
      seed({ sectionId: section.id }),
    )
      .map(({ id }) => id)
      .sort();
    const active = seed({ status: "active" });
    const late = tied.at(-1)!;
    const lateChild = seed({ parentThreadId: late });
    const lateGrandchild = seed({ parentThreadId: lateChild.id });
    const pinned = seed({ pinned: true, parentThreadId: late });
    const pinnedChild = seed({ parentThreadId: pinned.id });
    const hidden = seed({ visibility: "hidden" });
    const visibleOrphan = seed({ parentThreadId: hidden.id, status: "active" });
    const archived = seed();
    db.update(threads)
      .set({ archivedAt: 1000 })
      .where(eq(threads.id, archived.id))
      .run();
    db.update(threads)
      .set({ lastReadAt: null })
      .where(eq(threads.id, late))
      .run();
    const olderUnreadId = tied.at(-2)!;
    db.update(threads)
      .set({ lastReadAt: null })
      .where(eq(threads.id, olderUnreadId))
      .run();
    createPendingInteraction(db, {
      payload: JSON.stringify(createUserQuestionPayload()),
      providerId: "codex",
      providerRequestId: "test-sidebar-request",
      providerThreadId: "test-sidebar-provider-thread",
      threadId: late,
      turnId: "test-sidebar-turn",
    });

    const bootstrap = await app.request(
      "/api/v1/sidebar-bootstrap?view=compact",
    );
    expect(bootstrap.status).toBe(200);
    const first = sidebarBootstrapResponseSchema.parse(await bootstrap.json());
    expect(first.sections).toContainEqual(section);
    expect(first.page).toEqual({
      nextCursor: expect.any(String),
      hasUnread: true,
      pendingCount: 1,
    });
    const expectedFirstIds = [
      active.id,
      visibleOrphan.id,
      pinned.id,
      pinnedChild.id,
      ...tied.slice(0, 48),
    ];
    expect(new Set(first.personalProject.threads.map(({ id }) => id))).toEqual(
      new Set(expectedFirstIds),
    );

    const desktopBootstrap = await app.request(
      "/api/v1/sidebar-bootstrap?view=compact&attention=ids",
    );
    expect(desktopBootstrap.status).toBe(200);
    const desktop = sidebarBootstrapResponseSchema.parse(
      await desktopBootstrap.json(),
    );
    expect(desktop.page?.attention).toEqual({
      pendingThreadIds: [late],
      unreadThreadIds: [olderUnreadId],
    });
    expect(desktop.page?.pendingCount).toBe(1);
    expect(desktop.page?.hasUnread).toBe(true);
    expect(desktop.personalProject.threads.map(({ id }) => id)).not.toContain(
      olderUnreadId,
    );
    expect(
      (await app.request("/api/v1/sidebar-bootstrap?attention=ids")).status,
    ).toBe(400);

    const page = await app.request(
      "/api/v1/threads/sidebar-page?" +
        new URLSearchParams({
          cursor: first.page!.nextCursor!,
        }),
    );
    expect(page.status).toBe(200);
    const rest = sidebarThreadPageResponseSchema.parse(await page.json());
    expect(rest.nextCursor).toBeNull();
    expect(new Set(rest.threads.map(({ id }) => id))).toEqual(
      new Set([...tied.slice(48), lateChild.id, lateGrandchild.id]),
    );
    expect(
      rest.threads.find(({ id }) => id === lateGrandchild.id)?.parentThreadId,
    ).toBe(lateChild.id);
    expect(
      rest.threads.find(({ id }) => id === late)?.hasPendingInteraction,
    ).toBe(true);

    const smallBootstrap = await app.request(
      "/api/v1/sidebar-bootstrap?view=compact&limit=2",
    );
    expect(smallBootstrap.status).toBe(200);
    const small = sidebarBootstrapResponseSchema.parse(
      await smallBootstrap.json(),
    );
    expect(new Set(small.personalProject.threads.map(({ id }) => id))).toEqual(
      new Set([active.id, visibleOrphan.id, pinned.id, pinnedChild.id]),
    );
    const smallNext = await app.request(
      "/api/v1/threads/sidebar-page?" +
        new URLSearchParams({ cursor: small.page!.nextCursor!, limit: "2" }),
    );
    expect(smallNext.status).toBe(200);
    const smallRest = sidebarThreadPageResponseSchema.parse(
      await smallNext.json(),
    );
    expect(new Set(smallRest.threads.map(({ id }) => id))).toEqual(
      new Set(tied.slice(0, 2)),
    );
    expect(smallRest.nextCursor).not.toBeNull();
    expect(
      (await app.request("/api/v1/sidebar-bootstrap?limit=2")).status,
    ).toBe(400);
    expect(
      (await app.request("/api/v1/sidebar-bootstrap?view=compact&limit=0"))
        .status,
    ).toBe(400);

    const full = await app.request("/api/v1/sidebar-bootstrap");
    expect(full.status).toBe(200);
    const fullData = sidebarBootstrapResponseSchema.parse(await full.json());
    expect(fullData.page).toBeUndefined();
    expect(fullData.personalProject.threads.some(({ id }) => id === late)).toBe(
      true,
    );
    expect((await app.request("/api/v1/threads/" + late)).status).toBe(200);

    const sectionParams = new URLSearchParams({
      sectionId: section.id,
      limit: "2",
    });
    async function readSection() {
      const response = await app.request(
        "/api/v1/threads/sidebar-page?" + sectionParams,
      );
      expect(response.status).toBe(200);
      return sidebarThreadPageResponseSchema.parse(await response.json());
    }
    const sectionFirst = await readSection();
    expect(new Set(sectionFirst.threads.map(({ id }) => id))).toEqual(
      new Set(tied.slice(0, 2)),
    );
    sectionParams.set("cursor", sectionFirst.nextCursor!);
    expect(new Set((await readSection()).threads.map(({ id }) => id))).toEqual(
      new Set(tied.slice(2, 4)),
    );
    expect(
      (
        await app.request(
          "/api/v1/threads/sidebar-page?cursor=" + sectionFirst.nextCursor,
        )
      ).status,
    ).toBe(400);
    expect(
      (await app.request("/api/v1/threads/sidebar-page?cursor=invalid")).status,
    ).toBe(400);
    expect(
      (await app.request("/api/v1/threads/sidebar-page?limit=0")).status,
    ).toBe(400);
  });
});
