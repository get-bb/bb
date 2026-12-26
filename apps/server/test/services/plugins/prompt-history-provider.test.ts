import { promptHistoryEntries } from "@bb/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emitThreadWrite } from "../../../src/services/plugins/plugin-thread-writes.js";
import { insertPromptHistoryEntry } from "../../helpers/prompt-history.js";
import {
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../../helpers/seed.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../../helpers/test-app.js";

const PLUGIN = "bb--prompt-history";

describe("prompt history from the bundled plugin", () => {
  let harness: RunningTestServer;
  let projectId: string;
  let threadId: string;
  const read = async (path: string) => {
    const response = await fetch(harness.baseUrl + "/api/v1" + path);
    return {
      status: response.status,
      body: (await response.json()) as unknown,
    };
  };
  const lists = () => [
    `/projects/${projectId}/prompt-history`,
    `/threads/${threadId}/prompt-history`,
  ];

  beforeEach(async () => {
    harness = await startTestServer({ rememberPrompts: false });
    const { host } = seedHostSession(harness.deps, { id: "host-history" });
    projectId = seedProjectWithSource(harness.deps, { hostId: host.id }).project
      .id;
    threadId = seedThread(harness.deps, { projectId }).id;
    for (const [requestSequence, scope] of [
      [1, "project"],
      [2, "thread"],
    ] as const)
      insertPromptHistoryEntry(harness.db, {
        projectId,
        threadId,
        scope,
        requestSequence,
        input: [{ type: "text", text: scope, mentions: [] }],
      });
  });
  afterEach(() => harness.cleanup());

  it("takes over what an older bb remembered, records new messages, and stops when it is off", async () => {
    expect(
      await harness.pluginService.install("builtin:prompt-history", {
        kind: "root",
      }),
    ).toMatchObject({ id: PLUGIN, status: "running", statusDetail: null });
    for (const [index, path] of lists().entries())
      expect(await read(path)).toMatchObject({
        status: 200,
        body: [{ input: [{ text: index === 0 ? "project" : "thread" }] }],
      });

    const send = (sequence: number) =>
      harness.db.transaction((tx) =>
        emitThreadWrite(tx, "messageSent", () => ({
          threadId,
          projectId,
          parentThreadId: null,
          sequence,
          opening: false,
          initiator: "user",
          input: [{ type: "text", text: "new", mentions: [] }],
          hostId: null,
        })),
      );
    send(3);
    expect((await read(lists()[1]!)).body).toHaveLength(2);
    expect((await read("/prompt-history?limit=2")).body).toMatchObject({
      entries: [{ input: [{ text: "new" }] }, {}],
      nextCursor: expect.any(String),
    });
    expect(await read("/prompt-history?cursor=nope")).toMatchObject({
      status: 400,
      body: { message: "Invalid prompt history cursor" },
    });

    await harness.pluginService.setEnabled(PLUGIN, false);
    send(4);
    for (const path of lists())
      expect(await read(path)).toEqual({ status: 200, body: [] });
    expect(await read("/prompt-history")).toMatchObject({
      status: 501,
      body: {
        code: "not_configured",
        message:
          "Prompt history is off. Turn on the Prompt history plugin to see what you sent.",
      },
    });
    expect(harness.db.select().from(promptHistoryEntries).all()).toHaveLength(
      3,
    );

    await harness.pluginService.setEnabled(PLUGIN, true);
    expect((await read(lists()[1]!)).body).toHaveLength(2);
  });
});
