import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { environments, hosts } from "@bb/db";
import { queueParentSystemMessage } from "../../src/services/threads/parent-system-messages.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  completedItems,
  installServerAgent,
  lastAnswer,
  scriptLine,
  scriptRow,
  setSeam,
  SERVER_AGENT_PROVIDER_ID,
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
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const SLOW = 30_000;

interface TimelineRow {
  kind: string;
  role?: string;
  text?: string;
  initiator?: string;
  systemMessageKind?: string;
  turnRequest?: { kind: string; status: string };
}

interface NestedRow extends TimelineRow {
  children?: NestedRow[] | null;
}

interface Timeline {
  rows: TimelineRow[];
  pendingSteers: TimelineRow[];
}

interface QueuedMessage {
  id: string;
  updatedAt: number;
  content: { type: string; text?: string }[];
  state: string;
  waitingOn: { kind: string } | null;
}

type SendResult =
  | { delivery: "sent"; messageSequence: number | null }
  | { delivery: "queued"; queuedMessage: QueuedMessage };

function timeline(harness: TestAppHarness, threadId: string) {
  return api<Timeline>(harness, "GET", `/threads/${threadId}/timeline`);
}

function sendAs(
  harness: TestAppHarness,
  threadId: string,
  mode: string,
  text: string,
) {
  return api<SendResult>(harness, "POST", `/threads/${threadId}/send`, {
    input: textInput(text),
    mode,
  });
}

function queued(harness: TestAppHarness, threadId: string) {
  return api<QueuedMessage[]>(
    harness,
    "GET",
    `/threads/${threadId}/queued-messages`,
  );
}

function textOf(message: QueuedMessage): string {
  return message.content.map((item) => item.text ?? "").join("");
}

function requestOf(rows: StoredRow[], text: string): StoredRow {
  const row = rows.find(
    (candidate) =>
      candidate.type === "client/turn/requested" &&
      JSON.stringify(candidate.data.input).includes(text),
  );
  if (row === undefined) {
    throw new Error(`no request for "${text}" was stored`);
  }
  return row;
}

function acceptedAt(rows: StoredRow[], requestId: unknown): number[] {
  return rows.flatMap((row, index) =>
    row.type === "turn/input/accepted" && row.data.clientRequestId === requestId
      ? [index]
      : [],
  );
}

function completedAt(
  rows: StoredRow[],
  matches: (item: Record<string, unknown>) => boolean,
): number {
  return rows.findIndex(
    (row) =>
      row.type === "item/completed" &&
      matches(row.data.item as Record<string, unknown>),
  );
}

function userTexts(view: Timeline): string[] {
  return view.rows
    .filter((row) => row.kind === "conversation" && row.role === "user")
    .map((row) => String(row.text));
}

function toolRunning(harness: TestAppHarness, threadId: string): boolean {
  return storedRows(harness, threadId).some(
    (row) =>
      row.type === "item/toolCall/progress" &&
      String(row.data.message).startsWith("waited 1s"),
  );
}

const DIRECT_WORK = [
  toolLine("wait", { seconds: 3 }),
  toolLine("wait", { seconds: 2 }),
].join("\n");
const SCRIPT_WORK = scriptLine(
  `await tools.wait({ seconds: 2 });\nawait tools.wait({ seconds: 2 });\nreturn "the script ran to its end";`,
);

const STEER_CASES: {
  mode: ToolMode;
  work: "a direct tool call" | "a script";
  prompt: string;
}[] = [
  { mode: "direct", work: "a direct tool call", prompt: DIRECT_WORK },
  { mode: "both", work: "a direct tool call", prompt: DIRECT_WORK },
  { mode: "both", work: "a script", prompt: SCRIPT_WORK },
  { mode: "code-only", work: "a script", prompt: SCRIPT_WORK },
];

describe("the server agent: a message sent while it works", () => {
  let harness: TestAppHarness;

  beforeEach(async () => {
    setSeam({});
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
  }, 60_000);

  afterEach(async () => {
    setSeam({});
    await harness.cleanup();
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    expect(harness.db.select().from(environments).all()).toEqual([]);
  });

  async function working(mode: ToolMode, prompt: string): Promise<string> {
    await installServerAgent(harness, mode);
    const thread = await createServerPlacedThread(
      harness,
      SERVER_AGENT_PROVIDER_ID,
      prompt,
    );
    await waitFor(
      "the tool to be running",
      () => toolRunning(harness, thread.id),
      SLOW,
    );
    return thread.id;
  }

  for (const steerCase of STEER_CASES) {
    it(`H1 (${steerCase.mode}, ${steerCase.work}): a steer waits as a pending message for the round in progress, then joins the same turn and the model answers it`, async () => {
      const threadId = await working(steerCase.mode, steerCase.prompt);
      const sent = await sendAs(harness, threadId, "steer", "steer me now");
      expect(sent).toMatchObject({ delivery: "sent" });

      const request = requestOf(storedRows(harness, threadId), "steer me now");
      const turnId = storedRows(harness, threadId).find(
        (row) => row.type === "turn/started",
      )?.turnId;
      expect(request.data.target).toEqual({
        kind: "steer",
        expectedTurnId: turnId,
      });
      const waiting = await timeline(harness, threadId);
      expect(waiting.pendingSteers).toMatchObject([
        { text: "steer me now", turnRequest: { status: "pending" } },
      ]);
      expect(userTexts(waiting)).not.toContain("steer me now");
      expect(
        acceptedAt(storedRows(harness, threadId), request.data.requestId),
      ).toEqual([]);

      await waitForStatus(harness, threadId, "idle", SLOW);
      const rows = storedRows(harness, threadId);
      expect(completedTurns(harness, threadId)).toEqual(["completed"]);
      expect(rows.filter((row) => row.type === "turn/started")).toHaveLength(1);
      const accepted = acceptedAt(rows, request.data.requestId);
      expect(accepted).toHaveLength(1);
      expect(rows[accepted[0]!]?.turnId).toBe(turnId);

      const tools = toolItems(completedItems(harness, threadId));
      if (steerCase.work === "a script") {
        const script = scriptRow(tools);
        expect(script).toMatchObject({ status: "completed" });
        expect(String(script?.result)).toContain("the script ran to its end");
        expect(tools.filter((item) => item.tool === "wait")).toHaveLength(2);
        expect(
          completedAt(rows, (item) => item.tool === "codemode"),
        ).toBeLessThan(accepted[0]!);
      } else {
        expect(tools).toMatchObject([
          { tool: "wait", status: "completed", result: "Waited 3 seconds." },
        ]);
        expect(completedAt(rows, (item) => item.tool === "wait")).toBeLessThan(
          accepted[0]!,
        );
      }
      const answer = completedAt(
        rows,
        (item) =>
          item.type === "agentMessage" && item.text === "echo: steer me now",
      );
      expect(answer).toBeGreaterThan(accepted[0]!);
      expect(lastAnswer(harness, threadId)).toBe("echo: steer me now");

      const settled = await timeline(harness, threadId);
      expect(settled.pendingSteers).toEqual([]);
      expect(userTexts(settled)).toEqual([steerCase.prompt, "steer me now"]);
      expect(
        settled.rows.find((row) => row.text === "steer me now"),
      ).toMatchObject({ turnRequest: { kind: "steer", status: "accepted" } });
      expect(await queued(harness, threadId)).toEqual([]);
    });
  }

  it("H1: the default send mode steers a working thread, and a message sent as a new turn while it works is refused as for a host provider", async () => {
    const threadId = await working("direct", DIRECT_WORK);
    await expect(
      sendAs(harness, threadId, "auto", "sent the default way"),
    ).resolves.toMatchObject({ delivery: "sent" });
    await expect(
      sendAs(harness, threadId, "steer-if-active", "sent with enter"),
    ).resolves.toMatchObject({ delivery: "sent" });
    await expect(
      sendAs(harness, threadId, "start", "a new turn"),
    ).rejects.toThrow(/already active/u);
    await waitForStatus(harness, threadId, "idle", SLOW);
    const rows = storedRows(harness, threadId);
    expect(requestOf(rows, "sent the default way").data.target).toMatchObject({
      kind: "auto",
    });
    expect(requestOf(rows, "sent with enter").data.target).toMatchObject({
      kind: "steer",
    });
    expect(completedTurns(harness, threadId)).toEqual(["completed"]);
    expect(userTexts(await timeline(harness, threadId))).toEqual([
      DIRECT_WORK,
      "sent the default way",
      "sent with enter",
    ]);
    expect(lastAnswer(harness, threadId)).toBe("echo: sent with enter");
  });

  it("H1: a queued message waits in bb's queue, can be edited, deleted and sent now, and what is left starts the next turn", async () => {
    const threadId = await working("direct", toolLine("wait", { seconds: 4 }));
    const sends = [];
    for (const text of ["first queued", "second queued", "third queued"]) {
      sends.push(await sendAs(harness, threadId, "queue-if-active", text));
    }
    expect(sends).toMatchObject([
      {
        delivery: "queued",
        queuedMessage: { waitingOn: { kind: "thread-busy" } },
      },
      {
        delivery: "queued",
        queuedMessage: { waitingOn: { kind: "thread-busy" } },
      },
      {
        delivery: "queued",
        queuedMessage: { waitingOn: { kind: "thread-busy" } },
      },
    ]);
    const [first, second, third] = await queued(harness, threadId);
    expect([first, second, third].map((row) => textOf(row!))).toEqual([
      "first queued",
      "second queued",
      "third queued",
    ]);
    expect(
      storedRows(harness, threadId).filter(
        (row) => row.type === "client/turn/requested",
      ),
    ).toHaveLength(1);

    const edited = await api<QueuedMessage>(
      harness,
      "PATCH",
      `/threads/${threadId}/queued-messages/${second!.id}`,
      {
        expectedUpdatedAt: second!.updatedAt,
        input: textInput("second queued, edited"),
      },
    );
    expect(textOf(edited)).toBe("second queued, edited");
    const removed = await harness.app.request(
      `/api/v1/threads/${threadId}/queued-messages/${third!.id}`,
      { method: "DELETE" },
    );
    expect(removed.status).toBe(200);
    await expect(
      api(
        harness,
        "POST",
        `/threads/${threadId}/queued-messages/${first!.id}/send`,
        { mode: "steer" },
      ),
    ).resolves.toMatchObject({ delivery: "sent" });
    expect((await queued(harness, threadId)).map(textOf)).toEqual([
      "second queued, edited",
    ]);
    expect((await timeline(harness, threadId)).pendingSteers).toMatchObject([
      { text: "first queued" },
    ]);

    await waitFor(
      "the edited message to be answered",
      () => lastAnswer(harness, threadId) === "echo: second queued, edited",
      SLOW,
    );
    await waitForStatus(harness, threadId, "idle", SLOW);
    expect(completedTurns(harness, threadId)).toEqual([
      "completed",
      "completed",
    ]);
    const rows = storedRows(harness, threadId);
    const turns = rows
      .filter((row) => row.type === "turn/started")
      .map((row) => row.turnId);
    const firstRequest = requestOf(rows, "first queued");
    const editedRequest = requestOf(rows, "second queued, edited");
    expect(
      rows[acceptedAt(rows, firstRequest.data.requestId)[0]!]?.turnId,
    ).toBe(turns[0]);
    expect(editedRequest.data.target).toEqual({ kind: "new-turn" });
    expect(
      rows[acceptedAt(rows, editedRequest.data.requestId)[0]!]?.turnId,
    ).toBe(turns[1]);
    expect(JSON.stringify(rows)).not.toContain("third queued");
    expect(await queued(harness, threadId)).toEqual([]);
    expect(userTexts(await timeline(harness, threadId))).toEqual([
      toolLine("wait", { seconds: 4 }),
      "first queued",
      "second queued, edited",
    ]);
  });

  it("H1: a system notice from core joins the turn of a working thread, and starts a turn of an idle one", async () => {
    const threadId = await working("direct", toolLine("wait", { seconds: 3 }));
    const notice = {
      parentThreadId: threadId,
      systemMessageKind: "child-completed",
      systemMessageSubject: {
        kind: "thread",
        threadId: "thr_elsewhere",
        threadName: "Elsewhere",
      },
    } as const;
    await expect(
      queueParentSystemMessage(harness.deps, {
        ...notice,
        input: textInput("notice while working"),
      }),
    ).resolves.toBe(true);
    await waitForStatus(harness, threadId, "idle", SLOW);
    const first = storedRows(harness, threadId);
    expect(completedTurns(harness, threadId)).toEqual(["completed"]);
    const joined = requestOf(first, "notice while working");
    expect(joined.data).toMatchObject({
      initiator: "system",
      systemMessageKind: "child-completed",
      target: { kind: "auto" },
    });
    expect(acceptedAt(first, joined.data.requestId)).toHaveLength(1);
    expect(lastAnswer(harness, threadId)).toBe("echo: notice while working");
    expect(await queued(harness, threadId)).toEqual([]);

    await expect(
      queueParentSystemMessage(harness.deps, {
        ...notice,
        input: textInput("notice while idle"),
      }),
    ).resolves.toBe(true);
    await waitFor(
      "the idle notice to be answered",
      () => lastAnswer(harness, threadId) === "echo: notice while idle",
      SLOW,
    );
    await waitForStatus(harness, threadId, "idle", SLOW);
    expect(completedTurns(harness, threadId)).toEqual([
      "completed",
      "completed",
    ]);
    expect(
      requestOf(storedRows(harness, threadId), "notice while idle").data.target,
    ).toEqual({ kind: "new-turn" });
    const whole = await api<{ rows: NestedRow[] }>(
      harness,
      "GET",
      `/threads/${threadId}/timeline?includeNestedRows=true`,
    );
    const [, turn, , idleNotice] = whole.rows;
    expect(turn?.kind).toBe("turn");
    expect(turn?.children?.at(-1)).toMatchObject({
      role: "user",
      initiator: "system",
      systemMessageKind: "child-completed",
      text: "notice while working",
      turnRequest: { kind: "steer", status: "accepted" },
    });
    expect(idleNotice).toMatchObject({
      role: "user",
      initiator: "system",
      systemMessageKind: "child-completed",
      text: "notice while idle",
      turnRequest: { kind: "message", status: "accepted" },
    });
  });
});
