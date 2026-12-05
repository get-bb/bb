import type { Resource, ThreadState } from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Bb, callTool, deployment, newThread } from "./helpers.ts";

describe("a thread's resources", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment();
  });
  afterAll(() => bb.close());

  it("lets the agent put what it works on onto the thread's list, where everyone sees it", async () => {
    const thread = await newThread(bb);
    const tracked = await callTool(bb, thread.id, "resources", {
      action: "track",
      kind: "folder",
      title: "bb-150k",
      path: "/workspace/bb-150k",
    });
    expect(tracked.call.status).toBe("done");
    expect(tracked.state.resources).toHaveLength(1);
    expect(tracked.state.resources[0]).toMatchObject({
      kind: "folder",
      title: "bb-150k",
      ownership: "referenced",
      addedBy: { type: "agent" },
      data: { path: "/workspace/bb-150k" },
    });
    // Tracking the same place again does not list it twice.
    await callTool(bb, thread.id, "resources", {
      action: "track",
      kind: "folder",
      title: "bb-150k (main)",
      path: "/workspace/bb-150k",
    });
    const { resources } = await bb.api<{ resources: Resource[] }>(
      "sawyer",
      "GET",
      `/api/v1/resources/${thread.id}`,
    );
    expect(resources.map((resource) => resource.title)).toEqual([
      "bb-150k (main)",
    ]);

    // A person adds one too, and takes the agent's off.
    const mine = await bb.api<Resource>(
      "sawyer",
      "POST",
      `/api/v1/resources/${thread.id}`,
      {
        kind: "folder",
        title: "notes",
        data: { path: "/workspace/notes" },
      },
    );
    expect(mine.addedBy).toEqual({ type: "user", id: "sawyer" });
    await bb.api(
      "sawyer",
      "DELETE",
      `/api/v1/resources/${thread.id}/${resources[0]!.id}`,
    );
    const state = await bb.api<ThreadState>(
      "sawyer",
      "GET",
      `/api/v1/threads/${thread.id}/state`,
    );
    expect(state.resources.map((resource) => resource.title)).toEqual([
      "notes",
    ]);
  });

  it("refuses a kind nothing defines", async () => {
    const thread = await newThread(bb);
    const { call } = await callTool(bb, thread.id, "resources", {
      action: "track",
      kind: "spaceship",
      title: "x",
    });
    expect(call.status).toBe("error");
    expect(call.output).toContain('no kind "spaceship"');
  });
});
