import {
  definePlugin,
  type ServerApi,
  threadHost,
} from "@bb-box/agents-plugin";
import type { JobSummary, ThreadState } from "@bb-box/agents-protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { askPlugin } from "../ask/server.ts";
import type { Judged } from "../keep-going/contract.ts";
import {
  createKeepGoingPlugin,
  keepGoingPlugin,
  MAX_NUDGES,
  mightBeMidway,
  saidNothing,
  SILENT_ROW,
  SILENT_TITLE,
} from "../keep-going/server.ts";
import { type Bb, deployment, newThread, settled } from "./helpers.ts";

type World = {
  bb: Bb;
  /** What the judging model was shown, one entry for each time it was asked. */
  judged: string[];
  /** What it answers next; the last one repeats. An Error fails the call. */
  verdicts: (string | Error)[];
  /** The key it was asked with, each time. */
  keys: string[];
  /** Whether the thread's creator is signed in to OpenRouter. */
  signedIn: boolean;
};
const worlds: World[] = [];

/**
 * What a thread's requests sign in to providers with, as the model-access plugin says: the
 * creator's OpenRouter key while they are signed in, and nothing else (the echo model answers).
 */
const accessOf = (world: World) =>
  definePlugin({
    manifest: { id: "model-access", name: "Model access", core: true },
    server(bb: ServerApi) {
      bb.add(threadHost.modelAccess, {
        providers: () => [],
        resolve: async (providerId) =>
          providerId === "openrouter" && world.signedIn
            ? {
                credential: { type: "api_key", key: "sk-or-sawyer" },
                missing: "",
              }
            : { missing: "" },
      });
    },
  });

/** A deployment with the plugin in it, and a judge that answers from `verdicts`. */
async function open(
  judge = true,
  env: Record<string, string | undefined> = {},
  signedIn = judge,
): Promise<World> {
  const world: World = {
    bb: undefined as never,
    judged: [],
    verdicts: [],
    keys: [],
    signedIn: false,
  };
  const reply = (content: string) =>
    Response.json({
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 150, completion_tokens: 2, cost: 0.00002 },
    });
  const plugin = judge
    ? createKeepGoingPlugin({
        judge: {
          model: "tiny/judge",
          fetch: async (_url, init) => {
            world.keys.push(
              new Headers(init.headers).get("authorization") ?? "",
            );
            const sent = JSON.parse(String(init.body)) as {
              messages: { role: string; content: string }[];
            };
            world.judged.push(sent.messages[1]!.content);
            const next =
              world.verdicts.length > 1
                ? world.verdicts.shift()!
                : world.verdicts[0]!;
            if (next instanceof Error) {
              return Response.json(
                { error: { message: next.message } },
                { status: 500 },
              );
            }
            return reply(next);
          },
        },
      })
    : // As the deployment loads it: with no model key, there is nobody to judge.
      keepGoingPlugin;
  world.signedIn = signedIn;
  world.bb = await deployment(env, [plugin, askPlugin, accessOf(world)]);
  worlds.push(world);
  return world;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const world of worlds.splice(0)) await world.bb.close();
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What the agent said, in order: its words, with every step it took as `tool`. */
const saidBy = (state: ThreadState): string[] =>
  state.messages
    .filter((message) => message.role === "assistant")
    .flatMap((message) =>
      message.parts.flatMap((part) =>
        part.type === "text"
          ? [part.text]
          : part.type === "tool"
            ? ["tool"]
            : [],
      ),
    );
const count = (said: string[], text: string) =>
  said.filter((entry) => entry === text).length;

let sent = 0;

/** Send a message and return the thread once it has come to rest and `done` holds. */
async function converse(
  world: World,
  threadId: string,
  text: string,
  done: (state: ThreadState) => boolean = () => true,
): Promise<ThreadState> {
  await world.bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
    text,
    requestId: `keep-going-${++sent}`,
  });
  return world.bb.follow(
    "sawyer",
    threadId,
    (state) => settled(state) && done(state),
  );
}

const stateOf = (world: World, threadId: string) =>
  world.bb.api<ThreadState>(
    "sawyer",
    "GET",
    `/api/v1/threads/${threadId}/state`,
  );

/**
 * The echo model stands in for the agent. Told to call a tool, it calls it and then says what
 * the tool returned, which is a short message after a step: one that could be a word on the
 * way. Set going again, it is given a note with nothing a person said, and answers "Noted.".
 */
const step = (command: string) => `/tool bash ${JSON.stringify({ command })}`;
const NOTED = "Noted.";

describe("an agent that stops on what could be a progress update", () => {
  it("is set going again, with a note that is not shown in the thread", async () => {
    const world = await open();
    const thread = await newThread(world.bb);
    world.verdicts = ["CONTINUE", "DONE"];
    const asked = step("echo a-is-made");
    const state = await converse(world, thread.id, asked, (next) =>
      saidBy(next).includes(NOTED),
    );

    const said = saidBy(state);
    expect(said[0]).toBe("tool");
    expect(said[1]).toContain("The tool returned:");
    expect(said[1]).toContain("a-is-made");
    // It was given another turn, and took it.
    expect(said.slice(2)).toEqual([NOTED]);
    // The agent was told why it is going again. Nobody said that in the thread, so it is not
    // in it.
    expect(
      state.messages.filter((message) => message.role === "user"),
    ).toHaveLength(1);
    expect(JSON.stringify(state.messages)).not.toContain("<meta");
    // The small model was shown what was asked, what was done, and the message in question.
    expect(world.judged).toHaveLength(2);
    expect(world.judged[0]).toContain(`Asked: ${asked}`);
    expect(world.judged[0]).toContain("Steps so far (1):");
    expect(world.judged[0]).toContain("1. Ran: echo a-is-made");
    expect(world.judged[0]).toContain(
      "The message it just sent: The tool returned:",
    );
    expect(world.judged[1]).toContain(`The message it just sent: ${NOTED}`);
    // What the asking cost is counted as the thread's, under the model that was asked.
    await expect
      .poll(async () => {
        const spent = await world.bb.api<{ judged: Record<string, Judged> }>(
          "sawyer",
          "GET",
          `/api/v1/keepGoing/${thread.id}/spent`,
        );
        const row = spent.judged["openrouter/tiny/judge"];
        return row === undefined
          ? undefined
          : [row.input, row.output, row.cost.toFixed(5)];
      })
      .toEqual([300, 4, "0.00004"]);
  });

  it("is left alone when the small model says it was done", async () => {
    const world = await open();
    const thread = await newThread(world.bb);
    world.verdicts = ["DONE"];
    const state = await converse(world, thread.id, step("echo a-is-made"));
    await pause(200);
    const later = await stateOf(world, thread.id);
    expect(saidBy(later)).toEqual(saidBy(state));
    expect(saidBy(later)).not.toContain(NOTED);
    expect(world.judged).toHaveLength(1);
  });

  it("is only set going a few times in a row, so one that never acts does stop", async () => {
    const world = await open();
    const thread = await newThread(world.bb);
    world.verdicts = ["CONTINUE"];
    const first = await converse(
      world,
      thread.id,
      step("echo one"),
      (next) => count(saidBy(next), NOTED) >= MAX_NUDGES,
    );
    await pause(300);
    // What it said after its step, and one more for each of the three times it was set going.
    const rested = await stateOf(world, thread.id);
    expect(settled(rested)).toBe(true);
    expect(count(saidBy(rested), NOTED)).toBe(3);
    expect(saidBy(rested)).toHaveLength(saidBy(first).length);
    expect(world.judged).toHaveLength(3);

    // The next thing the user says starts the count again.
    await converse(
      world,
      thread.id,
      step("echo two"),
      (next) => count(saidBy(next), NOTED) >= 2 * MAX_NUDGES,
    );
    await pause(300);
    expect(count(saidBy(await stateOf(world, thread.id)), NOTED)).toBe(6);
    expect(world.judged).toHaveLength(6);
  });

  it("stops as before when nothing is there to judge, or the judging fails", async () => {
    // No model key: the plugin as the deployment loads it asks nobody.
    const fetched = vi.spyOn(globalThis, "fetch");
    const none = await open(false);
    const thread = await newThread(none.bb);
    const ended = await converse(none, thread.id, step("echo a-is-made"));
    await pause(200);
    expect(saidBy(await stateOf(none, thread.id))).toEqual(saidBy(ended));
    expect(saidBy(ended).at(-1)).toContain("a-is-made");
    expect(
      fetched.mock.calls.filter(([url]) => String(url).includes("openrouter")),
    ).toEqual([]);

    const reports = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = await open();
    const other = await newThread(failing.bb);
    failing.verdicts = [new Error("overloaded")];
    const kept = await converse(failing, other.id, step("echo a-is-made"));
    // The answer is not lost to a failed check. It is reported, and the run ends.
    expect(saidBy(kept).at(-1)).toContain("a-is-made");
    expect(failing.judged).toHaveLength(1);
    expect(
      reports.mock.calls.map((call) => call.map(String).join(" ")).join("\n"),
    ).toContain("Could not check whether the agent meant to stop: overloaded");
  });

  it("is asked with the creator's own sign-in, and not at all without one", async () => {
    // The thread's creator has signed in to nothing the judge could be asked with. (The
    // deployment's own key is no longer read for it at all.)
    const world = await open(true, {}, false);
    world.verdicts = ["CONTINUE", "DONE"];
    const thread = await newThread(world.bb);
    const ended = await converse(world, thread.id, step("echo a-is-made"));
    await pause(200);
    expect(world.judged).toEqual([]);
    expect(saidBy(await stateOf(world, thread.id))).toEqual(saidBy(ended));

    world.signedIn = true;
    const other = await newThread(world.bb);
    await converse(world, other.id, step("echo b-is-made"), (next) =>
      saidBy(next).includes(NOTED),
    );
    expect(world.keys).toEqual(["Bearer sk-or-sawyer", "Bearer sk-or-sawyer"]);
  });

  it("is not asked about when it ends on a question", async () => {
    const world = await open();
    const thread = await newThread(world.bb);
    world.verdicts = ["CONTINUE"];
    const state = await converse(
      world,
      thread.id,
      step("echo 'Which folder should I use?'"),
    );
    await pause(200);
    expect(saidBy(state).at(-1)).toMatch(/Which folder should I use\?\s*$/);
    expect(saidBy(await stateOf(world, thread.id))).not.toContain(NOTED);
    expect(world.judged).toEqual([]);
  });

  it("is not asked about when it has put a question to the person and waits for them", async () => {
    const world = await open();
    const thread = await newThread(world.bb);
    world.verdicts = ["CONTINUE"];
    const state = await converse(
      world,
      thread.id,
      `/tool ask_user ${JSON.stringify({ question: "Where to?", choices: ["Here", "There"] })}`,
    );
    await pause(200);
    // The thread waits on a person. What the agent said after asking is short and follows a
    // step, and still nobody is asked whether it meant to go on.
    expect(state.requests).toHaveLength(1);
    expect(saidBy(state).at(-1)).toContain("The tool returned:");
    expect(saidBy(await stateOf(world, thread.id))).not.toContain(NOTED);
    expect(world.judged).toEqual([]);
  });

  it("is not asked about while a command it left running will give it a turn", async () => {
    // A machine with real programs, where a command can be left running.
    const world = await open(true, {
      AGENTS_SANDBOX: "stand-in",
      AGENTS_COMMANDS_LOOK_MS: "250",
    });
    const thread = await newThread(world.bb);
    world.verdicts = ["DONE"];
    const state = await converse(
      world,
      thread.id,
      `/tool bash ${JSON.stringify({ command: "sleep 30", run_in_background: true })}`,
    );
    expect(saidBy(state).at(-1)).toContain("The tool returned:");
    const { jobs } = await world.bb.api<{ jobs: JobSummary[] }>(
      "sawyer",
      "GET",
      `/api/v1/commands/${thread.id}`,
    );
    expect(jobs.map((job) => job.status)).toEqual(["running"]);
    // It stopped to wait for the command, which is not stopping by accident.
    expect(world.judged).toEqual([]);
    await world.bb.api(
      "sawyer",
      "POST",
      `/api/v1/commands/${thread.id}/${jobs[0]!.id}/stop`,
      {},
    );
  });
});

/** The rows that say the agent ended on nothing. */
const silences = (state: ThreadState) =>
  state.messages.flatMap((message) =>
    message.parts.flatMap((part) =>
      part.type === "row" && part.kind === SILENT_ROW ? [part] : [],
    ),
  );

describe("an agent whose last message has nothing in it", () => {
  it("is told once to say something, with no model key and nobody judging", async () => {
    // The echo model answers `/empty` with an empty message, and the note that follows with
    // "Noted.".
    const fetched = vi.spyOn(globalThis, "fetch");
    const world = await open(false);
    const thread = await newThread(world.bb);
    const state = await converse(world, thread.id, "/empty", (next) =>
      saidBy(next).includes(NOTED),
    );
    await pause(200);

    const rested = await stateOf(world, thread.id);
    // The empty message is nothing to show; what it said when told to speak is.
    expect(saidBy(state)).toEqual([NOTED]);
    expect(saidBy(rested)).toEqual([NOTED]);
    // The note was for the model alone, and it spoke, so the thread has no row about silence.
    expect(
      rested.messages.filter((message) => message.role === "user"),
    ).toHaveLength(1);
    expect(JSON.stringify(rested.messages)).not.toContain("<meta");
    expect(silences(rested)).toEqual([]);
    expect(
      fetched.mock.calls.filter(([url]) => String(url).includes("openrouter")),
    ).toEqual([]);
  });

  it("is said to have stopped silent when it is empty again, and is not told again", async () => {
    const world = await open();
    const thread = await newThread(world.bb);
    // A judge that would always carry on: it is never asked about silence.
    world.verdicts = ["CONTINUE"];
    await world.bb.api(
      "sawyer",
      "POST",
      `/api/v1/threads/${thread.id}/messages`,
      {
        text: "/empty 2",
        requestId: `keep-going-${++sent}`,
      },
    );
    // Nothing the agent said is in the thread, so it comes to rest on the row.
    const state = await world.bb.follow(
      "sawyer",
      thread.id,
      (next) =>
        !next.busy && next.status !== "working" && silences(next).length > 0,
    );
    expect(silences(state).map((row) => row.title)).toEqual([SILENT_TITLE]);
    await pause(300);

    // It was told once, was silent again, and that was the end of it: one row, and no third
    // turn, which the echo model would have answered "Noted.".
    const rested = await stateOf(world, thread.id);
    expect(rested.busy).toBe(false);
    expect(silences(rested)).toHaveLength(1);
    expect(saidBy(rested)).toEqual([]);
    expect(
      rested.messages.filter((message) => message.role === "user"),
    ).toHaveLength(1);
    expect(JSON.stringify(rested.messages)).not.toContain("<meta");
    expect(world.judged).toEqual([]);

    // The next thing the user says starts over: an empty message is answered with a note again.
    const again = await converse(world, thread.id, "/empty", (next) =>
      saidBy(next).includes(NOTED),
    );
    expect(saidBy(again)).toEqual([NOTED]);
    expect(silences(again)).toHaveLength(1);
  });

  it("counts thinking and blank space as nothing, and any words as something", () => {
    const message = (content: unknown[]) =>
      ({ content }) as Parameters<typeof saidNothing>[0];
    expect(saidNothing(message([]))).toBe(true);
    expect(saidNothing(message([{ type: "text", text: " \n" }]))).toBe(true);
    expect(
      saidNothing(message([{ type: "thinking", thinking: "What now?" }])),
    ).toBe(true);
    expect(saidNothing(message([{ type: "text", text: "Done." }]))).toBe(false);
    expect(
      saidNothing(
        message([{ type: "toolCall", id: "1", name: "bash", arguments: {} }]),
      ),
    ).toBe(false);
  });
});

describe("an agent that says how the work is going with the progress tool", () => {
  it("is heard in the thread and carries on, with nothing judging it", async () => {
    // No small model at all: the tool alone keeps the turn going.
    const world = await open(false);
    const thread = await newThread(world.bb);
    const state = await converse(
      world,
      thread.id,
      `/tool progress ${JSON.stringify({ message: "a.txt is done, making b.txt next." })}`,
      (next) => saidBy(next).length >= 2,
    );
    // What it said is among its words, not among its steps; and it was given its next turn,
    // in which it was told that its words were shown.
    const expected = [
      "a.txt is done, making b.txt next.",
      "The tool returned:\n\nShown to them. Carry on with the work.",
    ];
    expect(saidBy(state)).toEqual(expected);
    // It reads the same to someone who opens the thread afterwards.
    expect(saidBy(await stateOf(world, thread.id))).toEqual(expected);
  });
});

describe("which final messages are worth asking about", () => {
  it("asks about a short message after some work, or one that says what comes next", () => {
    expect(
      mightBeMidway("b.txt done, waiting 3s then making c.txt next.", 2),
    ).toBe(true);
    expect(mightBeMidway("On it, I'll look into that now.", 0)).toBe(true);
    expect(mightBeMidway("Let me check the logs.", 0)).toBe(true);
  });

  it("does not ask about a question, a long answer, or plain talk before any work", () => {
    expect(mightBeMidway("Which folder should I use?", 3)).toBe(false);
    expect(mightBeMidway("Hello! Good to meet you.", 0)).toBe(false);
    expect(mightBeMidway("x".repeat(501), 3)).toBe(false);
    expect(mightBeMidway("", 3)).toBe(false);
  });
});
