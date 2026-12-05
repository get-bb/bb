import { describe, expect, it } from "vitest";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function postEvent(harness: TestAppHarness, body: unknown) {
  return harness.app.request("/api/v1/system/telemetry/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("setup guide telemetry", () => {
  it("rejects an exposure event with extra properties", async () => {
    await withTestHarness(async (harness) => {
      const response = await postEvent(harness, {
        name: "onboarding_exposed",
        properties: { entry: "first_run", variant: "new" },
      });

      expect(response.status).toBe(400);
    });
  });
});
