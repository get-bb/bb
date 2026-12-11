import { getThread } from "@bb/db";
import { threadSchema } from "@bb/domain";
import { describe, expect, it } from "vitest";
import { readJson } from "../helpers/json.js";
import {
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

async function patchThread(
  harness: TestAppHarness,
  threadId: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return harness.app.request(`/api/v1/threads/${threadId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("public thread incoming message display", () => {
  it("defaults to full and switches to compact and back through PATCH", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const thread = seedThread(harness.deps, { projectId: project.id });

      const initial = await harness.app.request(`/api/v1/threads/${thread.id}`);
      expect(
        threadSchema.parse(await readJson(initial)).incomingMessageDisplay,
      ).toBe("full");

      const compact = await patchThread(harness, thread.id, {
        incomingMessageDisplay: "compact",
      });
      expect(compact.status).toBe(200);
      expect(
        threadSchema.parse(await readJson(compact)).incomingMessageDisplay,
      ).toBe("compact");
      expect(getThread(harness.db, thread.id)?.incomingMessageDisplay).toBe(
        "compact",
      );

      const full = await patchThread(harness, thread.id, {
        incomingMessageDisplay: "full",
      });
      expect(full.status).toBe(200);
      expect(getThread(harness.db, thread.id)?.incomingMessageDisplay).toBe(
        "full",
      );
    });
  });

  it("rejects a value that is not full or compact and leaves the thread as it was", async () => {
    await withTestHarness(async (harness) => {
      const { host } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const thread = seedThread(harness.deps, { projectId: project.id });

      const response = await patchThread(harness, thread.id, {
        incomingMessageDisplay: "hidden",
      });
      expect(response.status).toBe(400);
      expect(getThread(harness.db, thread.id)?.incomingMessageDisplay).toBe(
        "full",
      );
    });
  });
});
