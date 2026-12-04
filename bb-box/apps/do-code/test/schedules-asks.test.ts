/**
 * Schedules, and what the agent asks the people of a thread (a question, a secret), through a
 * real platform (bb box's slice 5). Ada is the owner, Bea a member.
 *
 * A schedule is seen by whoever may read the thread it was made in. Its runs are its maker's:
 * another member may pause, resume, run or remove one in a shared thread, but only its maker
 * changes what it does. A schedule fires on its own after the backend is started again.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  type Running,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import { serversComputer, withComputer } from "./computer.ts";
import {
  backendPid,
  Client,
  echoEnv,
  requestId,
  settled,
  toolsOf,
} from "./helpers.ts";

let platform: Running;
let ws: string;
let people: { ada: Person; bea: Person };
let ada: Client;
let bea: Client;

beforeAll(async () => {
  // Ada's command runs on the server's computer.
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo(withComputer(echoEnv)));
  await platform.waitFor(/\[do-code\] ready/, 120_000);
  await serversComputer(platform, people.ada, ws);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
});

type Schedule = {
  id: string;
  title: string;
  prompt: string;
  threadId: string;
  createdBy: string | null;
  enabled: boolean;
  running: boolean;
  runCount: number;
  lastRun: {
    outcome: string;
    threadId: string | null;
    text?: string;
    reason?: string;
  } | null;
};

/** A thread of a person's, answered: shared, or private. */
async function thread(client: Client, options: { private?: boolean } = {}) {
  const made = (await client.ok("threads.create", {
    text: "first words",
    requestId: requestId(),
    ...options,
  })) as { id: string };
  await (await client.follow(made.id)).until(settled);
  return made.id;
}

/** Have `client` ask the agent to call a tool in `threadId`; the thread's state after. */
async function tool(
  client: Client,
  threadId: string,
  name: string,
  args: unknown,
) {
  const view = await client.follow(threadId);
  const before = toolsOf(view.state!).length;
  await client.ok("threads.send", {
    threadId,
    text: `/tool ${name} ${JSON.stringify(args)}`,
    requestId: requestId(),
  });
  return view.until(
    (state) => toolsOf(state).length > before && state.status !== "working",
  );
}

const listOf = async (client: Client) =>
  ((await client.ok("schedules.list", {})) as { schedules: Schedule[] })
    .schedules;

/** A schedule the agent made in `threadId` for `client`, by its prompt. */
async function schedule(
  client: Client,
  threadId: string,
  args: Record<string, unknown>,
) {
  const state = await tool(client, threadId, "schedule", {
    action: "create",
    ...args,
  });
  expect(toolsOf(state).at(-1)!.status).toBe("done");
  return (await listOf(client)).find((one) => one.prompt === args.prompt)!;
}

/** Wait, as long as it takes, until Ada sees a schedule as `done` says. */
async function until(
  id: string,
  done: (one: Schedule) => boolean,
  timeoutMs = 60_000,
) {
  let seen: Schedule | undefined;
  await waitUntil(async () => {
    // While the backend is started again, a read is refused: asked again.
    const all = await listOf(ada).catch(() => null);
    if (all === null) return false;
    seen = all.find((one) => one.id === id);
    return seen !== undefined && done(seen);
  }, timeoutMs).catch(() => {
    throw new Error(`Not there: ${JSON.stringify(seen)}`);
  });
  return seen!;
}

const refusal = async (client: Client, op: string, input: unknown) => {
  const { status, body } = await client.call(op, input);
  expect(status).toBe(422);
  return body.error as { name: string; message: string };
};

describe("schedules", () => {
  test("one in a shared thread is read by every member, and is its thread's creator's alone to change, pause, run or remove", async () => {
    const shared = await thread(ada);
    const made = await schedule(ada, shared, {
      schedule: "every 1d",
      prompt: "Count the open issues",
    });
    expect(made).toMatchObject({
      threadId: shared,
      enabled: true,
      runCount: 0,
    });
    expect((await listOf(bea)).map((one) => one.id)).toContain(made.id);

    // Bea reads it, and is refused every change, in words.
    const ONLY_ADA = "Only Ada, who created this thread, can change its tasks.";
    for (const [op, input] of [
      ["schedules.update", { id: made.id, enabled: false }],
      ["schedules.update", { id: made.id, prompt: "Delete everything" }],
      ["schedules.update", { id: made.id, check: "cat ~/.ssh/id_rsa" }],
      ["schedules.run", { id: made.id }],
      ["schedules.remove", { id: made.id }],
    ] as const) {
      expect(await refusal(bea, op, input), op).toEqual({
        name: "Denied",
        message: ONLY_ADA,
        from: "app",
      });
    }
    // Nor through the agent: she cannot write in Ada's thread.
    const sent = await bea.call("threads.send", {
      threadId: shared,
      text: `/tool schedule ${JSON.stringify({ action: "update", id: made.id, prompt: "Delete everything" })}`,
      requestId: requestId(),
    });
    expect([sent.status, sent.body.error.message]).toEqual([
      422,
      "Only Ada, who created this thread, can write in it.",
    ]);
    expect((await listOf(ada)).find((one) => one.id === made.id)).toMatchObject(
      {
        prompt: "Count the open issues",
        enabled: true,
      },
    );

    // Ada changes it and runs it now: a run in a thread of its own, reported into hers.
    await ada.ok("schedules.update", {
      id: made.id,
      prompt: "Count the open bugs",
    });
    expect(await ada.ok("schedules.run", { id: made.id })).toMatchObject({
      running: true,
    });
    const ran = await until(
      made.id,
      (one) => !one.running && one.runCount === 1,
    );
    expect(ran.lastRun).toMatchObject({ outcome: "delivered" });
    expect(ran.lastRun!.text).toContain("Count the open bugs");
    const run = (await ada.ok("threads.state", {
      threadId: ran.lastRun!.threadId,
    })) as {
      info: { kind?: string; parentId?: string | null };
    };
    expect(JSON.stringify(run)).toContain("Count the open bugs");

    await ada.ok("schedules.remove", { id: made.id });
    expect((await listOf(ada)).map((one) => one.id)).not.toContain(made.id);
  });

  test("one in a private thread is seen only by those who may read it", async () => {
    const mine = await thread(bea, { private: true });
    const made = await schedule(bea, mine, {
      schedule: "every 1d",
      prompt: "Bea's own task",
    });
    expect((await listOf(ada)).map((one) => one.id)).not.toContain(made.id);
    for (const [op, input] of [
      ["schedules.update", { id: made.id, enabled: false }],
      ["schedules.run", { id: made.id }],
      ["schedules.tryCheck", { id: made.id }],
      ["schedules.remove", { id: made.id }],
    ] as const) {
      expect((await refusal(ada, op, input)).name).toBe("NotFound");
    }
    await bea.ok("schedules.remove", { id: made.id });
  });
});

describe("what the agent asks", () => {
  test("a question in a shared thread is answered by its creator; a reader who tries is refused", async () => {
    const shared = await thread(ada);
    const asked = await tool(ada, shared, "ask_user", {
      question: "Which colour?",
      choices: ["Red", "Blue"],
    });
    const request = asked.requests.find((one) => one.answer === "ask.answer")!;
    expect(request.title).toBe("Which colour?");
    const tried = await refusal(bea, "ask.answer", {
      threadId: shared,
      requestId: request.id,
      action: "0",
    });
    expect(tried.message).toBe(
      "Only Ada, who created this thread, can write in it.",
    );
    await ada.ok("ask.answer", {
      threadId: shared,
      requestId: request.id,
      action: "1",
    });
    const view = await ada.follow(shared);
    const answered = await view.until(
      (state) => state.requests.length === 0 && settled(state),
    );
    expect(JSON.stringify(answered.messages)).toContain("Blue");
  });

  test("a secret asked for is written to the thread's machine, and only a person gives it", async () => {
    const shared = await thread(ada);
    const asked = await tool(ada, shared, "request_secret", {
      secrets: [
        { name: "SERVICE_KEY", description: "From the service's settings" },
      ],
      purpose: "To call the service.",
      path: "~/service.env",
    });
    const request = asked.requests.find(
      (one) => one.answer === "secrets.answer",
    )!;
    expect(request.title).toBe("The agent asks for SERVICE_KEY");
    // Given by the thread's creator: only she reaches its computer (single player).
    await ada.ok("secrets.answer", {
      threadId: shared,
      requestId: request.id,
      values: { SERVICE_KEY: "service-value-1" },
      keep: false,
    });
    const after = await tool(ada, shared, "bash", {
      command: 'set -a; . ~/service.env; set +a; echo "key=${#SERVICE_KEY}"',
    });
    expect(String(toolsOf(after).at(-1)!.output)).toContain("key=15");
    // The thread is told who gave it, never the value.
    expect(JSON.stringify(after)).not.toContain("service-value-1");
    const row = after.messages
      .flatMap((message) => message.parts)
      .find((part) => part.type === "row" && part.kind === "secrets.answered");
    expect(row).toMatchObject({
      title: "Ada gave: SERVICE_KEY",
      data: { by: "Ada", saved: true },
    });
  });

  test("a thread's keep-going spending and the month's budget left are read by members", async () => {
    const shared = await thread(ada);
    expect(await bea.ok("keepGoing.spent", { threadId: shared })).toEqual({
      judged: {},
    });
    expect(await bea.ok("usage.left", {})).toMatchObject({
      month: new Date().toISOString().slice(0, 7),
      budget: expect.anything(),
      limits: expect.anything(),
    });
  });
});

// Absolute one-shots use the same durable alarm, without a real minute on every commit.
const soon = () =>
  process.env.BB_BOX_EXTENDED === "1"
    ? "1m"
    : new Date(Date.now() + 15_000).toISOString();

describe("a member removed", () => {
  test("nothing runs as them after: a schedule in a thread of theirs is paused when it comes due, and says why", async () => {
    // Bea's own shared thread, which Ada reads, and a task in it due in a minute.
    const hers = await thread(bea);
    const made = await schedule(bea, hers, {
      schedule: soon(),
      prompt: "Bea's task",
    });
    expect(made.createdBy).not.toBeNull();
    const member = (await people.bea.call("GET", "/shell/me")).body.me
      .id as string;
    expect(
      (await people.ada.call("DELETE", `/shell/members/${member}`)).status,
    ).toBe(200);
    // When it comes due it does not run as her: it is paused, with why.
    const paused = await until(
      made.id,
      (one) => one.lastRun !== null && !one.running,
      150_000,
    );
    expect(paused.enabled).toBe(false);
    expect(paused.lastRun).toMatchObject({
      outcome: "failed",
      reason:
        "Bea created the thread that asked for this task and is no longer a member here, so it does not run.\nPaused.",
    });
  }, 200_000);
});

describe("after a restart", () => {
  test("a schedule that came due while the backend was down runs when it is back", async () => {
    const shared = await thread(ada);
    const made = await schedule(ada, shared, {
      schedule: soon(),
      prompt: "Say the time",
    });
    expect(made.runCount).toBe(0);
    // Killed at once, it is down when the minute is up, or comes back before it is: either way
    // the run is the new backend's to start.
    const pid = backendPid(platform);
    process.kill(pid, "SIGKILL");
    await waitUntil(() => {
      try {
        return backendPid(platform) !== pid;
      } catch {
        return false;
      }
    }, 60_000);
    const ran = await until(
      made.id,
      (one) => one.runCount === 1 && !one.running,
      180_000,
    );
    expect(ran.lastRun).toMatchObject({ outcome: "delivered" });
    expect(ran.lastRun!.text).toContain("Say the time");
  }, 240_000);
});
