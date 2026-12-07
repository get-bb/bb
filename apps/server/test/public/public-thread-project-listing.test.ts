import { getProject, getThread } from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { apiErrorSchema, threadListResponseSchema } from "@bb/server-contract";
import { expect, it } from "vitest";
import { readJson } from "../helpers/json.js";
import { seedThread } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it("does not list a thread whose project is missing", async () => {
  await withTestHarness(async (harness) => {
    const valid = seedThread(harness.deps, { projectId: PERSONAL_PROJECT_ID });
    const orphan = seedThread(harness.deps, { projectId: PERSONAL_PROJECT_ID });
    const missingProjectId = "proj_0";
    harness.db.$client.pragma("foreign_keys = OFF");
    try {
      harness.db.$client
        .prepare("UPDATE threads SET project_id = ? WHERE id = ?")
        .run(missingProjectId, orphan.id);
    } finally {
      harness.db.$client.pragma("foreign_keys = ON");
    }
    expect(getProject(harness.db, missingProjectId)).toBeNull();
    expect(getThread(harness.db, orphan.id)).toMatchObject({
      projectId: missingProjectId,
      archivedAt: null,
      deletedAt: null,
      visibility: "visible",
    });

    const routes = ["/api/v1/threads", "/api/v1/threads?limit=1"];
    for (const suffix of ["", "/timeline"]) {
      const response = await harness.app.request(
        `/api/v1/threads/${orphan.id}${suffix}`,
      );
      expect(response.status).toBe(404);
      expect(apiErrorSchema.parse(await readJson(response)).code).toBe(
        "thread_not_found",
      );
    }
    const validResponse = await harness.app.request(
      `/api/v1/threads/${valid.id}`,
    );
    expect(validResponse.status).toBe(200);

    for (const route of routes) {
      const response = await harness.app.request(route);
      expect(response.status).toBe(200);
      const entries = threadListResponseSchema.parse(await readJson(response));
      expect
        .soft(
          entries.map((entry) => entry.id),
          route,
        )
        .toEqual([valid.id]);
    }
  });
});
