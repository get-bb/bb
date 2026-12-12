import {
  archiveThread,
  createThread,
  createThreadSection,
  getThread,
  markThreadDeleted,
  getOwnerUserId,
} from "@bb/db";
import { threadSchema } from "@bb/domain";
import {
  apiErrorSchema,
  sidebarBootstrapResponseSchema,
  threadArchiveAllResponseSchema,
  threadChildSummaryResponseSchema,
  threadListResponseSchema,
} from "@bb/server-contract";
import { describe, expect, it } from "vitest";
import { waitForQueuedCommand } from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
} from "../helpers/seed.js";
import { archiveThreadAndReleaseChildren } from "../../src/services/threads/thread-ownership.js";
import { withTestHarness } from "../helpers/test-app.js";

describe("public thread parenting routes", () => {
  it.each([
    { mode: "inherit", parentSection: true },
    { mode: "inherit", parentSection: false },
    { mode: "explicit", parentSection: true },
    { mode: "clear", parentSection: true },
    { mode: "root", parentSection: true },
    { mode: "reparent", parentSection: true },
    { mode: "archive", parentSection: true },
    { mode: "archive", parentSection: false },
  ] as const)(
    "preserves section policy on $mode (parent section: $parentSection)",
    async ({ mode, parentSection }) => {
      await withTestHarness(async (harness) => {
        const { host } = seedHostSession(harness.deps);
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });
        const section = createThreadSection(harness.db, harness.deps.hub, {
          name: "Parent section",
        }).section;
        const original = createThreadSection(harness.db, harness.deps.hub, {
          name: "Child section",
        }).section;
        const parent = createThread(harness.db, harness.deps.hub, {
          createdByUserId: getOwnerUserId(harness.db),
          projectId: project.id,
          providerId: "codex",
          sectionId: parentSection ? section.id : null,
        });
        const child = createThread(harness.db, harness.deps.hub, {
          createdByUserId: getOwnerUserId(harness.db),
          projectId: project.id,
          providerId: "codex",
          parentThreadId: mode === "root" ? null : parent.id,
          sectionId: original.id,
        });
        const nextParent = seedThread(harness.deps, { projectId: project.id });
        const expectedSectionId =
          mode === "clear"
            ? null
            : ["explicit", "root", "reparent"].includes(mode)
              ? original.id
              : parent.sectionId;
        const expectedParentId = mode === "reparent" ? nextParent.id : null;

        if (mode === "archive") {
          archiveThreadAndReleaseChildren(harness.deps, {
            threadId: parent.id,
          });
        } else {
          const response = await harness.app.request(
            `/api/v1/threads/${child.id}`,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                parentThreadId: expectedParentId,
                ...(mode === "explicit" ? { sectionId: original.id } : {}),
                ...(mode === "clear" ? { sectionId: null } : {}),
              }),
            },
          );
          expect(response.status).toBe(200);
          expect(threadSchema.parse(await readJson(response))).toMatchObject({
            parentThreadId: expectedParentId,
            sectionId: expectedSectionId,
          });
        }
        expect(getThread(harness.db, child.id)).toMatchObject({
          parentThreadId: expectedParentId,
          sectionId: expectedSectionId,
          archivedAt: null,
        });
      });
    },
  );

  it("creates a child thread under a parent", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const parentThread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        inputText: "Coordinate child work",
        providerThreadId: "provider-parent-create-child",
        threadId: parentThread.id,
      });

      const response = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          origin: "app",
          projectId: project.id,
          providerId: "codex",
          model: "gpt-5",
          input: [{ type: "text", text: "Create child work" }],
          environment: {
            type: "reuse",
            environmentId: environment.id,
          },
          parentThreadId: parentThread.id,
        }),
      });

      expect(response.status).toBe(201);
      const createdThread = threadSchema.parse(await readJson(response));
      expect(createdThread.parentThreadId).toBe(parentThread.id);
      await expect(
        waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "turn.submit" &&
            command.threadId === parentThread.id,
          100,
        ),
      ).rejects.toThrow("Timed out waiting for queued command");
    });
  });

  it("inherits a hidden parent's visibility unless the request states one", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const hiddenParentThread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
        visibility: "hidden",
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        inputText: "Coordinate hidden child work",
        providerThreadId: "provider-hidden-parent-create-child",
        threadId: hiddenParentThread.id,
      });
      const createChild = async (visibility?: "hidden" | "visible") =>
        harness.app.request("/api/v1/threads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            origin: "app",
            projectId: project.id,
            providerId: "codex",
            model: "gpt-5",
            input: [{ type: "text", text: "Create child work" }],
            environment: { type: "reuse", environmentId: environment.id },
            parentThreadId: hiddenParentThread.id,
            ...(visibility === undefined ? {} : { visibility }),
          }),
        });

      const inheritedResponse = await createChild();
      expect(inheritedResponse.status).toBe(201);
      const inheritedThread = threadSchema.parse(
        await readJson(inheritedResponse),
      );
      expect(inheritedThread.parentThreadId).toBe(hiddenParentThread.id);
      expect(inheritedThread.visibility).toBe("hidden");

      const explicitResponse = await createChild("visible");
      expect(explicitResponse.status).toBe(201);
      expect(
        threadSchema.parse(await readJson(explicitResponse)).visibility,
      ).toBe("visible");
    });
  });

  it("makes a child of a hidden side-chat fork visible by default unless the request states hidden", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const sourceThread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
      });
      const sideChatThread = seedThread(harness.deps, {
        environmentId: environment.id,
        originKind: "fork",
        originPluginId: "side-chat",
        projectId: project.id,
        sourceThreadId: sourceThread.id,
        visibility: "hidden",
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        inputText: "Reply in side chat",
        providerThreadId: "provider-side-chat-create-child",
        threadId: sideChatThread.id,
      });
      const createChild = async (visibility?: "hidden" | "visible") =>
        harness.app.request("/api/v1/threads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            origin: "app",
            projectId: project.id,
            providerId: "codex",
            model: "gpt-5",
            input: [{ type: "text", text: "Create child work" }],
            environment: { type: "reuse", environmentId: environment.id },
            parentThreadId: sideChatThread.id,
            ...(visibility === undefined ? {} : { visibility }),
          }),
        });

      const defaultResponse = await createChild();
      expect(defaultResponse.status).toBe(201);
      const defaultThread = threadSchema.parse(await readJson(defaultResponse));
      expect(defaultThread.parentThreadId).toBe(sideChatThread.id);
      expect(defaultThread.visibility).toBe("visible");

      const listResponse = await harness.app.request(
        `/api/v1/threads?projectId=${project.id}`,
      );
      expect(listResponse.status).toBe(200);
      const listedThreads = threadListResponseSchema.parse(
        await readJson(listResponse),
      );
      expect(listedThreads.map((thread) => thread.id)).toContain(
        defaultThread.id,
      );
      expect(listedThreads.map((thread) => thread.id)).not.toContain(
        sideChatThread.id,
      );

      const explicitHiddenResponse = await createChild("hidden");
      expect(explicitHiddenResponse.status).toBe(201);
      expect(
        threadSchema.parse(await readJson(explicitHiddenResponse)).visibility,
      ).toBe("hidden");
    });
  });

  it("defaults a new child's parent notifications to auto and accepts updates", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const parentThread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
      });
      seedThreadRuntimeState(harness.deps, {
        environmentId: environment.id,
        inputText: "Coordinate child work",
        providerThreadId: "provider-parent-notifications",
        threadId: parentThread.id,
      });
      const createChild = async (parentNotifications?: "stuck") =>
        threadSchema.parse(
          await readJson(
            await harness.app.request("/api/v1/threads", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                origin: "app",
                projectId: project.id,
                providerId: "codex",
                model: "gpt-5",
                input: [{ type: "text", text: "Create child work" }],
                environment: { type: "reuse", environmentId: environment.id },
                parentThreadId: parentThread.id,
                ...(parentNotifications === undefined
                  ? {}
                  : { parentNotifications }),
              }),
            }),
          ),
        );

      expect((await createChild()).parentNotifications).toBe("auto");
      const stuckChild = await createChild("stuck");
      expect(stuckChild.parentNotifications).toBe("stuck");

      const updateResponse = await harness.app.request(
        `/api/v1/threads/${stuckChild.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ parentNotifications: "off" }),
        },
      );
      expect(updateResponse.status).toBe(200);
      expect(
        threadSchema.parse(await readJson(updateResponse)).parentNotifications,
      ).toBe("off");
      expect(getThread(harness.db, stuckChild.id)?.parentNotifications).toBe(
        "off",
      );
    });
  });

  it("creates and reparents a child thread under a parent from another project", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project: parentProject } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        name: "Parent Project",
        path: "/tmp/parent-project",
      });
      const { project: childProject } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        name: "Child Project",
        path: "/tmp/child-project",
      });
      const parentThread = seedThread(harness.deps, {
        projectId: parentProject.id,
      });
      const childEnvironment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: childProject.id,
      });

      const createResponse = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          origin: "app",
          projectId: childProject.id,
          providerId: "codex",
          model: "gpt-5",
          input: [{ type: "text", text: "Work in the other repo" }],
          environment: {
            type: "reuse",
            environmentId: childEnvironment.id,
          },
          parentThreadId: parentThread.id,
        }),
      });
      expect(createResponse.status).toBe(201);
      const createdThread = threadSchema.parse(await readJson(createResponse));
      expect(createdThread.parentThreadId).toBe(parentThread.id);
      expect(createdThread.projectId).toBe(childProject.id);

      const orphanThread = seedThread(harness.deps, {
        projectId: childProject.id,
      });
      const patchResponse = await harness.app.request(
        `/api/v1/threads/${orphanThread.id}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ parentThreadId: parentThread.id }),
        },
      );
      expect(patchResponse.status).toBe(200);
      expect(
        threadSchema.parse(await readJson(patchResponse)).parentThreadId,
      ).toBe(parentThread.id);

      const listResponse = await harness.app.request(
        `/api/v1/threads?parentThreadId=${parentThread.id}`,
      );
      expect(listResponse.status).toBe(200);
      const listed = threadListResponseSchema.parse(
        await readJson(listResponse),
      );
      expect(listed.map((thread) => thread.id).sort()).toEqual(
        [createdThread.id, orphanThread.id].sort(),
      );

      const bootstrapResponse = await harness.app.request(
        "/api/v1/sidebar-bootstrap",
      );
      expect(bootstrapResponse.status).toBe(200);
      const bootstrap = sidebarBootstrapResponseSchema.parse(
        await readJson(bootstrapResponse),
      );
      const childProjectThreads = bootstrap.projects.find(
        (project) => project.id === childProject.id,
      )?.threads;
      expect(childProjectThreads).toContainEqual(
        expect.objectContaining({
          id: createdThread.id,
          parentThreadId: parentThread.id,
          projectId: childProject.id,
        }),
      );
    });
  });

  it("returns child summary for a parent", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const parentThread = seedThread(harness.deps, {
        projectId: project.id,
      });
      seedThread(harness.deps, {
        parentThreadId: parentThread.id,
        projectId: project.id,
      });

      const archivedChild = seedThread(harness.deps, {
        parentThreadId: parentThread.id,
        projectId: project.id,
      });
      archiveThread(harness.deps.db, harness.deps.hub, archivedChild.id);
      const deletedChild = seedThread(harness.deps, {
        parentThreadId: parentThread.id,
        projectId: project.id,
      });
      markThreadDeleted(harness.deps.db, harness.deps.hub, {
        threadId: deletedChild.id,
      });
      seedThread(harness.deps, {
        parentThreadId: parentThread.id,
        projectId: project.id,
        visibility: "hidden",
      });
      seedThread(harness.deps, { projectId: project.id });

      const response = await harness.app.request(
        `/api/v1/threads/${parentThread.id}/child-summary`,
      );

      expect(response.status).toBe(200);
      const summary = threadChildSummaryResponseSchema.parse(
        await readJson(response),
      );
      expect(summary).toEqual({
        nonDeletedChildCount: 3,
        unarchivedDescendantCount: 1,
      });
    });
  });

  it("counts a live grandchild below an archived only child", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const parent = seedThread(harness.deps, { projectId: project.id });
      const child = seedThread(harness.deps, {
        projectId: project.id,
        parentThreadId: parent.id,
      });
      seedThread(harness.deps, {
        projectId: project.id,
        parentThreadId: child.id,
      });
      archiveThread(harness.db, harness.deps.hub, child.id);

      const response = await harness.app.request(
        `/api/v1/threads/${parent.id}/child-summary`,
      );
      expect(
        threadChildSummaryResponseSchema.parse(await readJson(response)),
      ).toEqual({
        nonDeletedChildCount: 1,
        unarchivedDescendantCount: 1,
      });
    });
  });

  it("keeps hidden children in ordinary confirmation and archive cascades", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const deleteParent = seedThread(harness.deps, {
        projectId: project.id,
      });
      const hiddenDeleteChild = seedThread(harness.deps, {
        parentThreadId: deleteParent.id,
        projectId: project.id,
        visibility: "hidden",
      });

      const deleteResponse = await harness.app.request(
        `/api/v1/threads/${deleteParent.id}`,
        {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ childThreadsConfirmed: false }),
        },
      );

      expect(deleteResponse.status).toBe(409);
      expect(
        apiErrorSchema.parse(await readJson(deleteResponse)),
      ).toMatchObject({ code: "child_threads_confirmation_required" });
      expect(getThread(harness.db, deleteParent.id)?.deletedAt).toBeNull();
      expect(getThread(harness.db, hiddenDeleteChild.id)?.deletedAt).toBeNull();

      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const archiveParent = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
      });
      const hiddenArchiveChild = seedThread(harness.deps, {
        environmentId: environment.id,
        parentThreadId: archiveParent.id,
        projectId: project.id,
        visibility: "hidden",
      });

      const summaryResponse = await harness.app.request(
        `/api/v1/threads/${archiveParent.id}/child-summary`,
      );
      expect(
        threadChildSummaryResponseSchema.parse(await readJson(summaryResponse)),
      ).toMatchObject({ unarchivedDescendantCount: 0 });

      const archiveResponse = await harness.app.request(
        `/api/v1/threads/${archiveParent.id}/archive-all`,
        { method: "POST" },
      );

      expect(archiveResponse.status).toBe(200);
      const archiveResult = threadArchiveAllResponseSchema.parse(
        await readJson(archiveResponse),
      );
      expect(archiveResult.archivedThreadIds).toEqual([
        hiddenArchiveChild.id,
        archiveParent.id,
      ]);
      expect(
        getThread(harness.db, archiveParent.id)?.archivedAt,
      ).not.toBeNull();
      expect(
        getThread(harness.db, hiddenArchiveChild.id)?.archivedAt,
      ).not.toBeNull();
    });
  });

  it("archives hierarchy children and hidden source-derived forks", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const sourceThread = seedThread(harness.deps, {
        environmentId: environment.id,
        projectId: project.id,
      });
      const childThread = seedThread(harness.deps, {
        environmentId: environment.id,
        parentThreadId: sourceThread.id,
        projectId: project.id,
      });
      const sideChatThread = seedThread(harness.deps, {
        environmentId: environment.id,
        originKind: "fork",
        originPluginId: "side-chat",
        visibility: "hidden",
        projectId: project.id,
        sourceThreadId: sourceThread.id,
      });

      const summaryResponse = await harness.app.request(
        `/api/v1/threads/${sourceThread.id}/child-summary`,
      );
      expect(
        threadChildSummaryResponseSchema.parse(await readJson(summaryResponse)),
      ).toMatchObject({ unarchivedDescendantCount: 1 });

      const response = await harness.app.request(
        `/api/v1/threads/${sourceThread.id}/archive-all`,
        { method: "POST" },
      );

      expect(response.status).toBe(200);
      const archiveResult = threadArchiveAllResponseSchema.parse(
        await readJson(response),
      );
      expect(archiveResult.archivedThreadIds).toEqual([
        childThread.id,
        sideChatThread.id,
        sourceThread.id,
      ]);
      expect(getThread(harness.db, sourceThread.id)?.archivedAt).not.toBeNull();
      expect(getThread(harness.db, childThread.id)?.archivedAt).not.toBeNull();
      const sideChat = getThread(harness.db, sideChatThread.id);
      expect(sideChat?.archivedAt).not.toBeNull();
      expect(sideChat?.sourceThreadId).toBe(sourceThread.id);
      expect(sideChat?.parentThreadId).toBeNull();
    });
  });

  it.each([false, true])(
    "archives all descendants once and preserves their parents (archived intermediary: %s)",
    async (archivedIntermediary) => {
      await withTestHarness(async (harness) => {
        const { host } = seedHostSession(harness.deps);
        const { project } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });
        const environment = seedEnvironment(harness.deps, {
          hostId: host.id,
          projectId: project.id,
        });
        const defaults = {
          environmentId: environment.id,
          projectId: project.id,
        };
        const root = seedThread(harness.deps, defaults);
        const child = seedThread(harness.deps, {
          ...defaults,
          parentThreadId: root.id,
        });
        const grandchild = seedThread(harness.deps, {
          ...defaults,
          parentThreadId: child.id,
        });
        const greatGrandchild = seedThread(harness.deps, {
          ...defaults,
          parentThreadId: grandchild.id,
        });
        const hiddenFork = seedThread(harness.deps, {
          ...defaults,
          originKind: "fork",
          visibility: "hidden",
          sourceThreadId: child.id,
          parentThreadId: child.id,
        });
        const forkChild = seedThread(harness.deps, {
          ...defaults,
          parentThreadId: hiddenFork.id,
        });
        if (archivedIntermediary) {
          archiveThread(harness.db, harness.deps.hub, grandchild.id);
        }
        const unrelated = seedThread(harness.deps, defaults);
        const visibleFork = seedThread(harness.deps, {
          ...defaults,
          originKind: "fork",
          sourceThreadId: child.id,
        });
        const archived = [
          root,
          child,
          grandchild,
          greatGrandchild,
          hiddenFork,
          forkChild,
        ];

        const summaryResponse = await harness.app.request(
          `/api/v1/threads/${root.id}/child-summary`,
        );
        const summary = threadChildSummaryResponseSchema.parse(
          await readJson(summaryResponse),
        );
        expect(summary.unarchivedDescendantCount).toBe(
          archivedIntermediary ? 3 : 4,
        );

        const response = await harness.app.request(
          `/api/v1/threads/${root.id}/archive-all`,
          { method: "POST" },
        );

        expect(response.status).toBe(200);
        const { archivedThreadIds } = threadArchiveAllResponseSchema.parse(
          await readJson(response),
        );
        expect(archivedThreadIds).toHaveLength(archivedIntermediary ? 5 : 6);
        expect([...archivedThreadIds].sort()).toEqual(
          archived
            .filter(
              (thread) => !archivedIntermediary || thread.id !== grandchild.id,
            )
            .map((thread) => thread.id)
            .sort(),
        );
        for (const thread of archived) {
          expect(getThread(harness.db, thread.id)).toMatchObject({
            archivedAt: expect.any(Number),
            parentThreadId: thread.parentThreadId,
            sourceThreadId: thread.sourceThreadId,
          });
          if (
            thread.parentThreadId !== null &&
            archivedThreadIds.includes(thread.parentThreadId) &&
            archivedThreadIds.includes(thread.id)
          ) {
            expect(archivedThreadIds.indexOf(thread.id)).toBeLessThan(
              archivedThreadIds.indexOf(thread.parentThreadId),
            );
          }
        }
        for (const thread of [unrelated, visibleFork]) {
          expect(getThread(harness.db, thread.id)?.archivedAt).toBeNull();
        }
      });
    },
  );

  it("excludes side chats from thread list results", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const sourceThread = seedThread(harness.deps, {
        projectId: project.id,
        title: "Source",
      });
      const forkThread = seedThread(harness.deps, {
        originKind: "fork",
        projectId: project.id,
        sourceThreadId: sourceThread.id,
        title: "Fork",
      });
      const sideChatThread = seedThread(harness.deps, {
        originKind: "fork",
        originPluginId: "side-chat",
        visibility: "hidden",
        projectId: project.id,
        sourceThreadId: sourceThread.id,
        title: "Side chat",
      });

      const response = await harness.app.request(
        `/api/v1/threads?projectId=${project.id}&archived=false`,
      );

      expect(response.status).toBe(200);
      const listedThreads = threadListResponseSchema.parse(
        await readJson(response),
      );
      expect(listedThreads.map((thread) => thread.id).sort()).toEqual(
        [sourceThread.id, forkThread.id].sort(),
      );
      expect(listedThreads.map((thread) => thread.id)).not.toContain(
        sideChatThread.id,
      );
    });
  });
});
