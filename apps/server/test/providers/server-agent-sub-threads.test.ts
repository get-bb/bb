import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hosts } from "@bb/db";
import { turnScope } from "@bb/domain";
import { groupHostDaemonEvents } from "@bb/host-daemon-contract";
import { internalAuthHeaders } from "../helpers/commands.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import {
  completedItems,
  installServerAgent,
  lastAnswer,
  scriptLine,
  scriptRow,
  SERVER_AGENT_PROVIDER_ID,
  setSeam,
  toolItems,
  toolLine,
  type ToolMode,
} from "../helpers/server-agent.js";
import {
  api,
  completedTurns,
  createServerPlacedThread,
  storedRows,
  waitFor,
  waitForStatus,
  type StoredRow,
} from "../helpers/server-placed.js";
import { acceptedAt, completedAt } from "../helpers/steer.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";

const SLOW = 40_000;
const ECHO_SERVER_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/plugins/bb-plugin-echo-server",
);
const ECHO_SERVER_PROVIDER_ID = "echo-server-agent";

interface Notice {
  row: StoredRow;
  text: string;
}

function noticesOf(
  harness: RunningTestServer,
  threadId: string,
  kind: string,
): Notice[] {
  return storedRows(harness, threadId)
    .filter(
      (row) =>
        row.type === "client/turn/requested" &&
        row.data.initiator === "system" &&
        row.data.systemMessageKind === kind,
    )
    .map((row) => ({
      row,
      text: (row.data.input as { text?: string }[])
        .map((item) => item.text ?? "")
        .join(""),
    }));
}

function childWork(mode: ToolMode, seconds: number): string {
  return mode === "direct"
    ? toolLine("wait", { seconds })
    : scriptLine(
        `await tools.wait({ seconds: ${seconds} });\nreturn "the child's result";`,
      );
}

function spawning(childPrompt: string, thenWaitSeconds: number): string {
  return scriptLine(
    [
      `const me = await tools.bb({ method: "self" });`,
      `const child = await tools.bb({ method: "threads.spawn", args: { projectId: me.projectId, providerId: "${SERVER_AGENT_PROVIDER_ID}", prompt: ${JSON.stringify(childPrompt)}, title: "The child", environment: { type: "project-default" }, parentThreadId: me.threadId } });`,
      ...(thenWaitSeconds > 0
        ? [`await tools.wait({ seconds: ${thenWaitSeconds} });`]
        : []),
      `return child.id;`,
    ].join("\n"),
  );
}

describe("the server agent: a thread it started under itself", () => {
  let harness: RunningTestServer;

  beforeEach(async () => {
    setSeam({});
    harness = await startTestServer({ seedFirstPartyProviders: false });
    harness.pluginService.bindSdk({ baseUrl: harness.baseUrl });
  }, 60_000);

  afterEach(async () => {
    setSeam({});
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    await harness.close();
  });

  function spawnedBy(parentId: string): string {
    const text = String(
      scriptRow(toolItems(completedItems(harness, parentId)))?.result,
    );
    const output = text.split("Output:\n")[1];
    if (output === undefined) {
      throw new Error(`the script did not complete: ${text}`);
    }
    return output.trim();
  }

  async function childOf(parentId: string): Promise<string> {
    const children = await waitFor(
      "the child thread",
      () =>
        api<{ id: string; parentThreadId: string | null }[]>(
          harness,
          "GET",
          `/threads?parentThreadId=${parentId}`,
        ).then((threads) =>
          threads.filter((thread) => thread.parentThreadId === parentId)
            .length > 0
            ? threads.filter((thread) => thread.parentThreadId === parentId)
            : null,
        ),
      SLOW,
    );
    return children[0]!.id;
  }

  function startParent(
    mode: ToolMode,
    childPrompt: string,
    waitSeconds: number,
  ) {
    if (mode !== "direct") {
      return createServerPlacedThread(
        harness,
        SERVER_AGENT_PROVIDER_ID,
        spawning(childPrompt, waitSeconds),
      );
    }
    return createServerPlacedThread(
      harness,
      SERVER_AGENT_PROVIDER_ID,
      waitSeconds > 0 ? toolLine("wait", { seconds: waitSeconds }) : "hello",
    );
  }

  async function startChild(
    mode: ToolMode,
    parentId: string,
    childPrompt: string,
  ): Promise<string> {
    if (mode !== "direct") {
      return childOf(parentId);
    }
    const child = await createServerPlacedThread(
      harness,
      SERVER_AGENT_PROVIDER_ID,
      childPrompt,
      { parentThreadId: parentId, title: "The child" },
    );
    return child.id;
  }

  for (const mode of ["code-only", "both", "direct"] satisfies ToolMode[]) {
    const how =
      mode === "direct"
        ? "started under it through the API"
        : "it started from a script";

    it(`H3 (${mode}): an idle parent is told that the child ${how} finished, which starts a turn of the parent`, async () => {
      await installServerAgent(harness, mode);
      const parent = await startParent(mode, childWork(mode, 3), 0);
      await waitForStatus(harness, parent.id, "idle", SLOW);
      const childId = await startChild(mode, parent.id, childWork(mode, 3));
      if (mode !== "direct") {
        expect(spawnedBy(parent.id)).toBe(childId);
      }
      expect(noticesOf(harness, parent.id, "child-completed")).toEqual([]);

      const [notice] = await waitFor(
        "the parent to be told",
        () => {
          const notices = noticesOf(harness, parent.id, "child-completed");
          return notices.length > 0 ? notices : null;
        },
        SLOW,
      );
      await waitFor(
        "the parent's answer to the notice",
        () => completedTurns(harness, parent.id).length === 2,
        SLOW,
      );
      await waitForStatus(harness, parent.id, "idle", SLOW);

      expect(notice?.row.data).toMatchObject({
        initiator: "system",
        systemMessageKind: "child-completed",
        systemMessageSubject: { kind: "thread", threadId: childId },
        target: { kind: "new-turn" },
      });
      expect(notice?.text).toContain(childId);
      expect(notice?.text).toContain(
        mode === "direct" ? "Waited 3 seconds." : "the child's result",
      );
      expect(completedTurns(harness, parent.id)).toEqual([
        "completed",
        "completed",
      ]);
      expect(completedTurns(harness, childId)).toEqual(["completed"]);
      expect(noticesOf(harness, parent.id, "child-completed")).toHaveLength(1);
      expect(lastAnswer(harness, parent.id)).toBe(`echo: ${notice?.text}`);
    }, 90_000);

    it(`H3 (${mode}): a working parent is told that the child ${how} finished as a steer, in the turn it is in`, async () => {
      await installServerAgent(harness, mode);
      const parent = await startParent(mode, "hello from the child", 5);
      await waitFor(
        "the parent's wait to run",
        () =>
          storedRows(harness, parent.id).some(
            (row) =>
              row.type === "item/toolCall/progress" &&
              String(row.data.message).startsWith("waited 1s"),
          ),
        SLOW,
      );
      const childId = await startChild(mode, parent.id, "hello from the child");
      await waitForStatus(harness, parent.id, "idle", SLOW);

      const rows = storedRows(harness, parent.id);
      const notices = noticesOf(harness, parent.id, "child-completed");
      expect(notices).toHaveLength(1);
      const turnId = rows.find((row) => row.type === "turn/started")?.turnId;
      expect(notices[0]?.row.data).toMatchObject({
        systemMessageSubject: { kind: "thread", threadId: childId },
        target: { kind: "auto", expectedTurnId: turnId },
      });
      expect(notices[0]?.text).toContain("echo: hello from the child");
      expect(completedTurns(harness, parent.id)).toEqual(["completed"]);
      const accepted = acceptedAt(rows, notices[0]?.row.data.requestId);
      expect(accepted).toHaveLength(1);
      expect(
        completedAt(
          rows,
          (item) => item.tool === (mode === "direct" ? "wait" : "codemode"),
        ),
      ).toBeLessThan(accepted[0]!);
      const tools = toolItems(completedItems(harness, parent.id));
      expect(tools.at(-1)).toMatchObject({ status: "completed" });
      expect(lastAnswer(harness, parent.id)).toBe(`echo: ${notices[0]?.text}`);
    }, 90_000);
  }

  it("H3: a parent is told when its child's turn fails", async () => {
    await installServerAgent(harness, "code-only");
    const parent = await startParent("code-only", "/fail the child broke", 0);
    const childId = await childOf(parent.id);
    const [notice] = await waitFor(
      "the parent to be told",
      () => {
        const notices = noticesOf(harness, parent.id, "child-failed");
        return notices.length > 0 ? notices : null;
      },
      SLOW,
    );
    await waitFor(
      "the parent's answer to the notice",
      () => lastAnswer(harness, parent.id) === `echo: ${notice?.text}`,
      SLOW,
    );
    await waitForStatus(harness, parent.id, "idle", SLOW);
    expect(notice?.row.data).toMatchObject({
      systemMessageSubject: { kind: "thread", threadId: childId },
    });
    expect(notice?.text).toContain("the child broke");
    expect(completedTurns(harness, childId)).toEqual(["failed"]);
  }, 90_000);

  it("H3: a parent is told when a child of another provider is stuck on a question, and again when it finishes", async () => {
    await installServerAgent(harness, "direct");
    const fixture = await harness.pluginService.installPath(ECHO_SERVER_ROOT);
    expect(fixture.statusDetail ?? fixture.status).toBe("running");
    const parent = await createServerPlacedThread(
      harness,
      SERVER_AGENT_PROVIDER_ID,
      "hello",
    );
    await waitForStatus(harness, parent.id, "idle", SLOW);
    const child = await createServerPlacedThread(
      harness,
      ECHO_SERVER_PROVIDER_ID,
      "ask me first",
      { parentThreadId: parent.id, title: "The asking child" },
    );

    const [stuck] = await waitFor(
      "the parent to be told the child is stuck",
      () => {
        const notices = noticesOf(harness, parent.id, "child-needs-attention");
        return notices.length > 0 ? notices : null;
      },
      SLOW,
    );
    await waitFor(
      "the parent's answer to the notice",
      () => lastAnswer(harness, parent.id) === `echo: ${stuck?.text}`,
      SLOW,
    );
    expect(stuck?.row.data).toMatchObject({
      initiator: "system",
      systemMessageSubject: { kind: "thread", threadId: child.id },
    });
    expect(stuck?.text).toContain("user question");

    const pending = await waitFor("the question", async () => {
      const list = await api<{ id: string; status: string }[]>(
        harness,
        "GET",
        `/threads/${child.id}/interactions`,
      );
      return list.find((interaction) => interaction.status === "pending");
    });
    await api(
      harness,
      "POST",
      `/threads/${child.id}/interactions/${pending.id}/resolve`,
      { kind: "user_answer", answers: { flavor: { selected: ["loud"] } } },
    );
    const [done] = await waitFor(
      "the parent to be told the child finished",
      () => {
        const notices = noticesOf(harness, parent.id, "child-completed");
        return notices.length > 0 ? notices : null;
      },
      SLOW,
    );
    await waitFor(
      "the parent's answer to the second notice",
      () => lastAnswer(harness, parent.id) === `echo: ${done?.text}`,
      SLOW,
    );
    await waitForStatus(harness, parent.id, "idle", SLOW);
    expect(done?.text).toContain("answered: loud");
    expect(completedTurns(harness, parent.id)).toEqual([
      "completed",
      "completed",
      "completed",
    ]);
  }, 90_000);
});

describe("the server agent: a thread of a host provider under it", () => {
  let harness: RunningTestServer;

  beforeEach(async () => {
    setSeam({});
    harness = await startTestServer({ seedFirstPartyProviders: false });
  }, 60_000);

  afterEach(async () => {
    setSeam({});
    await harness.close();
  });

  it("H3: a parent placed in the server is told when a child that runs on a machine finishes", async () => {
    await installServerAgent(harness, "direct");
    const parent = await createServerPlacedThread(
      harness,
      SERVER_AGENT_PROVIDER_ID,
      "hello",
    );
    await waitForStatus(harness, parent.id, "idle", SLOW);

    const { host, session } = seedHostSession(harness.deps);
    const { project } = seedProjectWithSource(harness.deps, {
      hostId: host.id,
      path: "/tmp/server-agent-host-child",
    });
    const environment = seedEnvironment(harness.deps, {
      hostId: host.id,
      projectId: project.id,
      path: "/tmp/server-agent-host-child",
      status: "ready",
    });
    const child = seedThread(harness.deps, {
      projectId: project.id,
      environmentId: environment.id,
      parentThreadId: parent.id,
      status: "active",
      title: "The child on a machine",
    });
    seedThreadRuntimeState(harness.deps, {
      environmentId: environment.id,
      providerThreadId: "provider-host-child",
      threadId: child.id,
    });
    seedTurnStarted(harness.deps, { threadId: child.id, turnId: "turn-child" });
    const response = await harness.app.request("/internal/session/events", {
      method: "POST",
      headers: internalAuthHeaders(harness),
      body: JSON.stringify({
        sessionId: session.id,
        eventGroups: groupHostDaemonEvents([
          {
            threadId: child.id,
            event: {
              type: "turn/completed",
              status: "completed",
              threadId: child.id,
              providerThreadId: "provider-host-child",
              scope: turnScope("turn-child"),
            },
          },
        ]),
      }),
    });
    expect(response.status, await response.clone().text()).toBe(200);

    const [notice] = await waitFor(
      "the parent to be told",
      () => {
        const notices = noticesOf(harness, parent.id, "child-completed");
        return notices.length > 0 ? notices : null;
      },
      SLOW,
    );
    await waitFor(
      "the parent's answer to the notice",
      () => lastAnswer(harness, parent.id) === `echo: ${notice?.text}`,
      SLOW,
    );
    await waitForStatus(harness, parent.id, "idle", SLOW);
    expect(notice?.row.data).toMatchObject({
      initiator: "system",
      systemMessageSubject: { kind: "thread", threadId: child.id },
      target: { kind: "new-turn" },
    });
    expect(completedTurns(harness, parent.id)).toEqual([
      "completed",
      "completed",
    ]);
  }, 90_000);
});
