import { threadSchema } from "@bb/domain";
import { threadTimelineResponseSchema } from "@bb/server-contract";
import { describe, expect, it } from "vitest";
import { waitForQueuedCommand } from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import {
  seedEnvironment,
  seedHost,
  seedHostSession,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

describe("the caption of an agent-only prompt input", () => {
  it("shows under the message and stays off the host daemon's wire", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps, { id: "host-caption" });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/caption-project",
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
        path: "/tmp/caption-project",
      });

      const response = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          origin: "app",
          projectId: project.id,
          providerId: "codex",
          model: "gpt-5",
          input: [
            { type: "text", text: "Fix the build", mentions: [] },
            {
              type: "text",
              text: "\n\n[Context the person does not see.]",
              mentions: [],
              caption: "Context: the build log",
              visibility: "agent-only",
            },
          ],
          environment: { type: "reuse", environmentId: environment.id },
        }),
      });
      expect(response.status).toBe(201);
      const thread = threadSchema.parse(await readJson(response));

      const queued = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === thread.id,
      );
      if (queued.command.type !== "thread.start") {
        throw new Error("Expected queued thread.start command");
      }
      // The command as a daemon reads it: the provider is given the text, and
      // the caption, bb's label for the person, is no part of it.
      expect(queued.command.input).toEqual([
        { type: "text", text: "Fix the build", mentions: [] },
        {
          type: "text",
          text: "\n\n[Context the person does not see.]",
          mentions: [],
          visibility: "agent-only",
        },
      ]);

      const timelineResponse = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );
      const timeline = threadTimelineResponseSchema.parse(
        await readJson(timelineResponse),
      );
      const userRows = timeline.rows.filter(
        (row) => row.kind === "conversation" && row.role === "user",
      );
      expect(userRows).toMatchObject([
        { text: "Fix the build", contextCaptions: ["Context: the build log"] },
      ]);
    });
  });

  it("is refused on an input the person sees", async () => {
    await withTestHarness(async (harness) => {
      const host = seedHost(harness.deps, { id: "host-caption-visible" });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
        path: "/tmp/caption-visible-project",
      });

      const response = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          origin: "app",
          projectId: project.id,
          providerId: "codex",
          input: [
            {
              type: "text",
              text: "Fix the build",
              mentions: [],
              caption: "Hint: bee",
            },
          ],
          environment: { type: "project-default" },
        }),
      });

      expect(response.status).toBe(400);
    });
  });
});
