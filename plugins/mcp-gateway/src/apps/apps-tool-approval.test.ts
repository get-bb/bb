import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { callThroughGateway } from "../agent-tools.js";
import { APP_EXTENSIONS } from "../engine/apps.js";
import type { ApproveCall } from "../engine/gateway.js";
import { createTestRig } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import { createAppsService } from "./service.js";
import type { AppsService } from "./service.js";
import { APP_MIGRATIONS, createAppSnapshotStore } from "./store.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

async function boardApp(answer: string | null): Promise<{
  rig: TestRig;
  apps: AppsService;
  appId: string;
  asked: Parameters<ApproveCall>[0][];
}> {
  const asked: Parameters<ApproveCall>[0][] = [];
  const created = createTestRig({
    servers: { board: "modern" },
    apps: { board: {} },
    gateway: {
      clientExtensions: APP_EXTENSIONS,
      approveCall: (input) => {
        asked.push(input);
        return Promise.resolve(answer);
      },
    },
  });
  rig = created;
  const db = new Database(":memory:");
  for (const statement of APP_MIGRATIONS) db.exec(statement);
  const apps = createAppsService({
    gateway: created.gateway,
    store: createAppSnapshotStore(db),
    send: async () => {},
    log: () => {},
  });
  await callThroughGateway(
    created.gateway,
    { name: "board__show_board", arguments: {} },
    {
      threadId: "thr_1",
      projectId: "proj_1",
      callId: "call_1",
      signal: new AbortController().signal,
    },
    apps,
  );
  const found = apps.find("thr_1", "call_1");
  if (found === null) throw new Error("no app for call_1");
  asked.length = 0;
  return { rig: created, apps, appId: found.id, asked };
}

describe("an app's own calls and the thread's ask-first approval", () => {
  it("still asks the thread's approver for a read-only tool the app runs without the strip", async () => {
    const { rig, apps, appId, asked } = await boardApp(null);
    expect(
      await apps.callTool({
        appId,
        name: "board_refresh",
        arguments: {},
        confirmed: false,
        signal: new AbortController().signal,
      }),
    ).toMatchObject({ status: "done" });
    expect(asked).toMatchObject([
      {
        threadId: "thr_1",
        connection: { slug: "board" },
        tool: "board_refresh",
      },
    ]);
    expect(rig.servers.board?.appToolCalls).toContain("board_refresh");
  });

  it("does not run a read-only tool the approver refuses", async () => {
    const { rig, apps, appId, asked } = await boardApp(
      "The person declined the call.",
    );
    const result = await apps.callTool({
      appId,
      name: "board_refresh",
      arguments: {},
      confirmed: false,
      signal: new AbortController().signal,
    });
    expect(JSON.stringify(result)).toContain("The person declined the call.");
    expect(asked).toHaveLength(1);
    expect(rig.servers.board?.appToolCalls ?? []).not.toContain(
      "board_refresh",
    );
  });

  it("counts the strip's Allow once as the approval and does not ask again", async () => {
    const { rig, apps, appId, asked } = await boardApp(
      "The person declined the call.",
    );
    expect(
      await apps.callTool({
        appId,
        name: "board_move",
        arguments: { card: "Draft spec", to: "Done" },
        confirmed: true,
        signal: new AbortController().signal,
      }),
    ).toMatchObject({ status: "done" });
    expect(asked).toEqual([]);
    expect(rig.servers.board?.appToolCalls).toContain("board_move");
  });
});
