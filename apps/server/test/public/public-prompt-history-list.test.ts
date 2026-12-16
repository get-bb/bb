import {
  getThread,
  createPromptHistoryEntry,
  listQueuedThreadMessages,
} from "@bb/db";
import { promptHistoryListResponseSchema } from "@bb/server-contract";
import { describe, expect, it, vi } from "vitest";
import {
  readAttachment,
  storeAttachment,
} from "../../src/services/projects/attachments.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness, startTestServer } from "../helpers/test-app.js";
import { installServiceReader } from "../helpers/service-reader.js";
import {
  RecentPrompts,
  PromptHistory,
  ThreadSections,
} from "@get-bb/plugin/history";

describe("public prompt history list route", () => {
  it("keeps scoped recent prompts distinct from accepted history pages for installed clients", async () => {
    const server = await startTestServer();
    try {
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      const { host } = seedHostSession(server.deps);
      const make = () => {
        const { project } = seedProjectWithSource(server.deps, {
          hostId: host.id,
        });
        const { id } = seedThread(server.deps, { projectId: project.id });
        return { projectId: project.id, threadId: id };
      };
      const a = make(),
        b = make();
      const saved = await storeAttachment(
        server.db,
        server.config.dataDir,
        a.projectId,
        new File(["preserved"], "notes.txt", { type: "text/plain" }),
      );
      const mention = {
        kind: "project" as const,
        label: "App",
        projectId: a.projectId,
      };
      const first = createPromptHistoryEntry(server.db, {
        ...a,
        scope: "thread",
        requestSequence: 1,
        createdAt: 10,
        input: [
          {
            type: "text",
            text: "App",
            mentions: [{ start: 0, end: 3, resource: mention }],
          },
          {
            type: "localFile",
            path: saved.path,
            name: saved.name,
            sizeBytes: saved.sizeBytes,
          },
        ],
      });
      const start = createPromptHistoryEntry(server.db, {
        ...a,
        scope: "project",
        requestSequence: 2,
        createdAt: 20,
        input: textInput("Plan the change"),
      });
      const other = createPromptHistoryEntry(server.db, {
        ...b,
        scope: "thread",
        requestSequence: 1,
        createdAt: 30,
        input: textInput("Review release"),
      });
      const { client: recent, refused } = await installServiceReader(
        server,
        "recent-prompts",
        RecentPrompts,
        (c) => c.forThread(a.threadId),
      );
      expect(refused).toContain("active plugin");
      expect(recent).not.toHaveProperty("list");
      const { client: pages } = await installServiceReader(
        server,
        "prompt-pages",
        PromptHistory,
        (c) => c.list(),
      );
      expect(pages).not.toHaveProperty("forProject");
      const sdk = server.pluginService.getApi("recent-prompts")?.sdk;
      if (!sdk) throw Error("Missing SDK");
      const queued = textInput("Still in the queue");
      await sdk.threads.queuedMessages.create({
        threadId: a.threadId,
        input: queued,
        model: "fake-model",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
      });
      const thread = await recent.forThread(a.threadId);
      expect(thread).toEqual(
        await sdk.threads.promptHistory({ threadId: a.threadId }),
      );
      expect(thread).toHaveLength(2);
      expect(thread[0]?.input).toEqual(queued);
      expect(thread[1]).toMatchObject({
        id: first.id,
        input: [
          { mentions: [{ resource: mention }] },
          { type: "localFile", sourceProjectId: a.projectId },
        ],
      });
      const project = await recent.forProject(a.projectId, { limit: 1 });
      expect(project).toEqual(
        await sdk.projects.promptHistory({ projectId: a.projectId, limit: 1 }),
      );
      expect(project.map((row) => row.id)).toEqual([start.id]);
      const page = await pages.list({ limit: 2 });
      expect(page).toEqual(
        await sdk.experimental_promptHistory.list({ limit: 2 }),
      );
      expect(page.entries.map((row) => row.id)).toEqual([other.id, start.id]);
      if (!page.nextCursor) throw Error("Expected history cursor");
      const tail = await pages.list({ cursor: page.nextCursor, limit: 2 });
      expect(tail.entries.map((row) => row.id)).toEqual([first.id]);
      expect(tail.nextCursor).toBeNull();
      await expect(pages.list({ cursor: "invalid" })).rejects.toMatchObject({
        status: 400,
      });
      await expect(
        recent.forProject(a.projectId, { limit: 0 }),
      ).rejects.toThrow();
      await expect(pages.list({}, AbortSignal.abort())).rejects.toThrow();
      await expect(
        Reflect.apply(recent.forThread, null, [
          a.threadId,
          { threadId: b.threadId },
        ]),
      ).rejects.toThrow();
      await server.pluginService.setEnabled("recent-prompts", false);
      expect(() => recent.forThread(a.threadId)).toThrow();
      expect(await pages.list({ limit: 2 })).toEqual(page);
    } finally {
      vi.unstubAllGlobals();
      await server.close();
    }
  });

  it("keeps section edits separate and detaches assigned threads only on deletion", async () => {
    const server = await startTestServer();
    try {
      server.pluginService.bindSdk({ baseUrl: server.baseUrl });
      const { host } = seedHostSession(server.deps);
      const { project } = seedProjectWithSource(server.deps, {
        hostId: host.id,
      });
      const { id: threadId } = seedThread(server.deps, {
        projectId: project.id,
      });
      const { client, refused } = await installServiceReader(
        server,
        "section-reader",
        ThreadSections,
        (c) => c.create("draft"),
      );
      expect(refused).toContain("active plugin");
      const sdk = server.pluginService.getApi("section-reader")?.sdk;
      if (!sdk) throw Error("Missing SDK");
      expect(await client.list()).toEqual([]);
      const { id } = await client.create(" Notes ");
      expect(await client.list()).toEqual(await sdk.threadSections.list());
      await expect(
        sdk.threadSections.create({ name: "Notes" }),
      ).rejects.toMatchObject({ status: 409, code: "section_name_conflict" });
      await sdk.threads.update({ threadId, sectionId: id });
      expect(await client.rename(id, "Review")).toEqual({
        id,
        name: "Review",
        updatedThreadCount: 0,
      });
      expect(getThread(server.db, threadId)?.sectionId).toBe(id);
      expect(await client.delete(id)).toEqual({
        id,
        name: "Review",
        updatedThreadCount: 1,
      });
      expect(getThread(server.db, threadId)?.sectionId).toBeNull();
      await expect(client.delete(id)).rejects.toMatchObject({
        status: 404,
        code: "section_not_found",
      });
      expect(await sdk.threadSections.list()).toEqual([]);
      await server.pluginService.setEnabled("section-reader", false);
      expect(() => client.create("After stop")).toThrow();
    } finally {
      vi.unstubAllGlobals();
      await server.close();
    }
  });

  it.each(["localImage", "localFile"] as const)(
    "restores history %s attachments into another project's queued prompt",
    async (type) => {
      await withTestHarness(async (harness) => {
        const { host } = seedHostSession(harness.deps);
        const { project: source } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });
        const { project: destination } = seedProjectWithSource(harness.deps, {
          hostId: host.id,
        });
        const sourceThread = seedThread(harness.deps, { projectId: source.id });
        const destinationThread = seedThread(harness.deps, {
          projectId: destination.id,
        });
        const attachment = await storeAttachment(
          harness.deps.db,
          harness.deps.config.dataDir,
          source.id,
          new File(
            ["attachment bytes"],
            type === "localImage" ? "attachment.png" : "attachment.txt",
            {
              type: type === "localImage" ? "image/png" : "text/plain",
            },
          ),
        );
        createPromptHistoryEntry(harness.deps.db, {
          projectId: source.id,
          threadId: sourceThread.id,
          scope: "thread",
          requestSequence: 1,
          input: [
            ...textInput("Review this attachment"),
            { type, path: attachment.path },
          ],
        });

        const history = promptHistoryListResponseSchema.parse(
          await readJson(await harness.app.request("/api/v1/prompt-history")),
        );
        const input = history.entries[0]!.input;
        const response = await harness.app.request(
          `/api/v1/threads/${destinationThread.id}/queued-messages`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              input,
              model: "gpt-5",
              reasoningLevel: "medium",
              permissionMode: "full",
              serviceTier: "default",
            }),
          },
        );

        expect(response.status, JSON.stringify(await readJson(response))).toBe(
          201,
        );
        expect(
          (
            await readAttachment(
              harness.deps.config.dataDir,
              destination.id,
              attachment.path,
            )
          ).content.toString(),
        ).toBe("attachment bytes");
        const queued = listQueuedThreadMessages(
          harness.deps.db,
          destinationThread.id,
        )[0]!;
        expect(JSON.parse(queued.content)).toEqual([
          ...textInput("Review this attachment"),
          { type, path: attachment.path },
        ]);
        const edited = await harness.app.request(
          `/api/v1/threads/${destinationThread.id}/queued-messages/${queued.id}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              input,
              expectedUpdatedAt: queued.updatedAt,
            }),
          },
        );
        expect(edited.status).toBe(200);
        expect(
          listQueuedThreadMessages(harness.deps.db, destinationThread.id)[0]!
            .content,
        ).toBe(queued.content);
      });
    },
  );

  it("reports the machine for host file history and rejects reuse on another machine", async () => {
    await withTestHarness(async (harness) => {
      const { host: hostA } = seedHostSession(harness.deps, { id: "host-a" });
      const { host: hostB } = seedHostSession(harness.deps, { id: "host-b" });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: hostA.id,
      });
      const threadOn = (hostId: string) =>
        seedThread(harness.deps, {
          projectId: project.id,
          environmentId: seedEnvironment(harness.deps, {
            hostId,
            projectId: project.id,
            path: `/tmp/${crypto.randomUUID()}`,
          }).id,
        });
      const source = threadOn(hostA.id);
      createPromptHistoryEntry(harness.deps.db, {
        projectId: project.id,
        threadId: source.id,
        scope: "thread",
        requestSequence: 1,
        input: [{ type: "localFile", path: "/tmp/report.txt" }],
      });
      const history = promptHistoryListResponseSchema.parse(
        await readJson(await harness.app.request("/api/v1/prompt-history")),
      );
      const input = history.entries[0]!.input;
      expect(input).toEqual([
        {
          type: "localFile",
          path: "/tmp/report.txt",
          hostId: "host-a",
        },
      ]);
      const queue = (threadId: string) =>
        harness.app.request(`/api/v1/threads/${threadId}/queued-messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            input,
            model: "gpt-5",
            reasoningLevel: "medium",
            permissionMode: "full",
            serviceTier: "default",
          }),
        });

      expect((await queue(threadOn(hostB.id).id)).status).toBe(400);
      const sameMachine = threadOn(hostA.id);
      expect((await queue(sameMachine.id)).status).toBe(201);
      expect(
        JSON.parse(
          listQueuedThreadMessages(harness.deps.db, sameMachine.id)[0]!.content,
        ),
      ).toEqual([{ type: "localFile", path: "/tmp/report.txt" }]);
    });
  });

  it("pages every prompt newest first with its project, thread, and scope", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const first = seedThread(harness.deps, { projectId: project.id });
      const second = seedThread(harness.deps, { projectId: project.id });
      const seed = (
        threadId: string,
        requestSequence: number,
        text: string,
        createdAt: number,
        scope: "project" | "thread" = "thread",
      ) =>
        createPromptHistoryEntry(harness.deps.db, {
          projectId: project.id,
          threadId,
          scope,
          requestSequence,
          input: textInput(text),
          createdAt,
        });
      const oldest = seed(first.id, 1, "Investigate auth flow", 10);
      const older = seed(first.id, 2, "Fix the login test", 20);
      const newer = seed(second.id, 1, "Write release notes", 30, "project");
      const newest = seed(second.id, 2, "Review release notes", 40);
      const page = async (query: string) =>
        promptHistoryListResponseSchema.parse(
          await readJson(
            await harness.app.request(`/api/v1/prompt-history?${query}`),
          ),
        );

      const firstPage = await page("limit=2");
      expect(firstPage.entries).toEqual([
        {
          id: newest.id,
          createdAt: 40,
          input: textInput("Review release notes"),
          projectId: project.id,
          threadId: second.id,
          scope: "thread",
        },
        {
          id: newer.id,
          createdAt: 30,
          input: textInput("Write release notes"),
          projectId: project.id,
          threadId: second.id,
          scope: "project",
        },
      ]);
      if (firstPage.nextCursor === null) throw new Error("expected a cursor");

      const secondPage = await page(`limit=2&cursor=${firstPage.nextCursor}`);
      expect(secondPage.entries.map((entry) => entry.id)).toEqual([
        older.id,
        oldest.id,
      ]);
      expect(secondPage.nextCursor).toBeNull();
    });
  });

  it("rejects a malformed cursor or limit", async () => {
    await withTestHarness(async (harness) => {
      for (const url of [
        "/api/v1/prompt-history?cursor=not-a-cursor",
        "/api/v1/prompt-history?limit=bad",
        "/api/v1/prompt-history?limit=0",
      ]) {
        const response = await harness.app.request(url);
        expect(response.status, url).toBe(400);
      }
    });
  });
});
