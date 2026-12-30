import { threadSchema, turnRequestEventDataSchema } from "@bb/domain";
import { listEvents } from "@bb/db/testing";
import { expect, it } from "vitest";
import { waitForQueuedCommand } from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import { textInput } from "../helpers/prompt-input.js";
import { seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it.each([true, false])(
  "identifies a CLI parent only for agent calls (verified: %s)",
  async (verified) => {
    await withTestHarness(async (harness) => {
      const { thread, project, environment } = seedThreadFixture(harness, {
        environment: { path: "/tmp/cli-parent" },
        thread: { status: "idle" },
      });
      const message = "Inspect the changelog";
      const response = await harness.app.request("/api/v1/threads", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-bb-cli": "1",
          "x-bb-caller-thread": thread.id,
          ...(verified
            ? {
                "x-bb-caller-thread-token": harness.deps.threadTokens.issue(
                  thread.id,
                ),
              }
            : {}),
        },
        body: JSON.stringify({
          origin: "cli",
          projectId: project.id,
          providerId: "codex",
          environment: { type: "reuse", environmentId: environment.id },
          parentThreadId: thread.id,
          senderThreadId: thread.id,
          startedOnBehalfOf: null,
          input: textInput(message),
        }),
      });
      expect(response.status).toBe(201);
      const child = threadSchema.parse(await readJson(response));
      const { command } = await waitForQueuedCommand(
        harness,
        ({ command }) =>
          command.type === "thread.start" && command.threadId === child.id,
      );
      if (command.type !== "thread.start") throw new Error("Missing start");
      const event = listEvents(harness.db, { threadId: child.id }).find(
        (row) => row.type === "client/turn/requested",
      );
      if (!event) throw new Error("Missing turn request");
      const turn = turnRequestEventDataSchema.parse(JSON.parse(event.data));
      expect(turn.initiator).toBe("user");
      expect(command.options.permissionEscalation).toBe("ask");
      const text = command.input
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n\n");
      expect(text).toBe(
        verified
          ? `[bb message from thread:${thread.id}]\n\n${message}`
          : message,
      );
      expect(
        turn.input.filter((part) => part.visibility !== "agent-only"),
      ).toEqual(textInput(message));
    });
  },
);
