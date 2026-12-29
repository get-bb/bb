import { fileURLToPath } from "node:url";
import { archiveThread, getThread } from "@bb/db";
import { listEvents } from "@bb/db/testing";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { afterEach, expect, it, vi } from "vitest";
import * as mentions from "../../src/services/plugins/plugin-mentions.js";
import * as threadEvents from "../../src/services/threads/thread-events.js";
import { acceptThreadSendRequest } from "../../src/services/threads/thread-send-request.js";
import { textInput } from "../helpers/prompt-input.js";
import { seedThread, seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

afterEach(() => vi.restoreAllMocks());

it.each(["host", "server"] as const)(
  "refuses a direct %s send if the thread is archived during mention resolution",
  async (placement) => {
    await withTestHarness(async (harness) => {
      const { db, deps, hub } = harness;
      if (placement === "server") {
        const echo = await harness.pluginService.installPath(
          fileURLToPath(
            new URL(
              "../fixtures/plugins/bb-plugin-echo-server",
              import.meta.url,
            ),
          ),
        );
        expect(echo.status).toBe("running");
      }
      const thread =
        placement === "server"
          ? seedThread(deps, {
              projectId: PERSONAL_PROJECT_ID,
              providerId: "echo-server-placed",
            })
          : seedThreadFixture(harness).thread;

      vi.spyOn(
        mentions,
        "resolvePluginMentionContextInputs",
      ).mockImplementationOnce(async () => {
        archiveThread(db, hub, thread.id);
        expect(getThread(db, thread.id)).toMatchObject({
          status: "idle",
          archivedAt: expect.any(Number),
        });
        return [];
      });

      const append = vi.spyOn(
        threadEvents,
        "appendPreparedClientTurnRequestedEventWithNotificationInTransaction",
      );
      const result = acceptThreadSendRequest(deps, {
        senderUserId: null,
        thread,
        payload: {
          input: textInput("follow-up"),
          mode: "auto",
          model: placement === "server" ? "echo-server-1" : "gpt-5",
          permissionMode: "full",
          reasoningLevel: "medium",
          serviceTier: "default",
        },
      });
      await expect.soft(result).rejects.toMatchObject({
        status: 409,
        body: { code: "thread_not_writable", details: { reason: "archived" } },
      });
      expect.soft(append.mock.calls).toHaveLength(0);
      const requests = listEvents(db, { threadId: thread.id }).filter(
        (event) => event.type === "client/turn/requested",
      );
      expect(requests).toHaveLength(0);
    });
  },
);
