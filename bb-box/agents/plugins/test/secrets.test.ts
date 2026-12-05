import { MAX_SECRET_CHARS, type ThreadState } from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DotenvError, reconcileDotenv } from "../secrets/dotenv.ts";
import { secrets } from "../secrets/contract.ts";
import { resolveInHome, secretsPlugin } from "../secrets/server.ts";
import { SYSTEM_CALLER } from "@bb-box/agents-plugin";
import {
  type Bb,
  callTool,
  deployment,
  newThread,
  settled,
} from "./helpers.ts";

describe("reconcileDotenv", () => {
  it("adds to an empty file", () => {
    expect(reconcileDotenv("", { A: "one", B: "two" })).toEqual({
      content: "A='one'\nB='two'\n",
      added: ["A", "B"],
      updated: [],
      unchanged: [],
    });
  });

  it("changes an assignment where it stands and leaves every other line alone", () => {
    const before =
      "# keys\r\nexport A=old # first\r\n\r\nB = 'same'\r\nC=\"x\"\r\n";
    const after = reconcileDotenv(before, { A: "new", B: "same", D: "added" });
    expect(after.content).toBe(
      "# keys\r\nexport A='new' # first\r\n\r\nB = 'same'\r\nC=\"x\"\r\nD='added'\r\n",
    );
    expect(after).toMatchObject({
      added: ["D"],
      updated: ["A"],
      unchanged: ["B"],
    });
  });

  it("quotes a value so that it reads back as it was typed", () => {
    expect(reconcileDotenv("", { A: "it's" }).content).toBe(`A="it's"\n`);
    expect(reconcileDotenv("", { A: "has # hash and $var" }).content).toBe(
      "A='has # hash and $var'\n",
    );
    expect(() => reconcileDotenv("", { A: `both ' and "` })).toThrow(
      DotenvError,
    );
  });

  it("refuses a file it cannot change safely", () => {
    expect(() => reconcileDotenv("A=1\nA=2\n", { A: "3" })).toThrow(
      /more than once/,
    );
    expect(() =>
      reconcileDotenv('KEY="-----BEGIN\nMIIE\n-----END"\n', { A: "3" }),
    ).toThrow(/several lines/);
  });

  it("adds after a last line that had no newline", () => {
    expect(reconcileDotenv("B=keep", { A: "one" }).content).toBe(
      "B=keep\nA='one'\n",
    );
  });
});

describe("resolveInHome", () => {
  it("resolves against the current directory and keeps inside the home", () => {
    expect(resolveInHome(".env", "/home/a/repo", "/home/a")).toBe(
      "/home/a/repo/.env",
    );
    expect(
      resolveInHome("./conf/../.env.local", "/home/a/repo", "/home/a"),
    ).toBe("/home/a/repo/.env.local");
    expect(resolveInHome("~/x/.env", "/home/a/repo", "/home/a/")).toBe(
      "/home/a/x/.env",
    );
    expect(resolveInHome("/home/a/.env", "/tmp", "/home/a")).toBe(
      "/home/a/.env",
    );
    expect(
      resolveInHome("../../etc/passwd", "/home/a/repo", "/home/a"),
    ).toBeNull();
    expect(resolveInHome("/etc/passwd", "/home/a", "/home/a")).toBeNull();
    expect(resolveInHome("/home/ab/.env", "/home/a", "/home/a")).toBeNull();
    // The home itself, and a folder, are not files.
    expect(resolveInHome("..", "/home/a/repo", "/home/a")).toBeNull();
    expect(resolveInHome("conf/", "/home/a", "/home/a")).toBeNull();
  });
});

describe("secrets", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({ AGENTS_SANDBOX: "stand-in" }, [secretsPlugin]);
  });
  afterAll(() => bb.close());

  const KEY = "sk-test-51Hq9zXvT0pSecretValue";
  const ASK = {
    secrets: [
      {
        name: "OPENAI_API_KEY",
        description: "From platform.openai.com, API keys",
      },
    ],
    purpose: "To run the evals.",
  };

  const stateOf = (threadId: string) =>
    bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
  // Answered with "keep in my credentials" off: these are about the file. What is kept is
  // masked wherever it is printed, and is covered by the credential store's own tests.
  const answer = (threadId: string, requestId: string, body: object) =>
    bb.request(
      "sawyer",
      "POST",
      `/api/v1/secrets/${threadId}/requests/${requestId}`,
      {
        keep: false,
        ...body,
      },
    );
  /** The thread once the agent has had the turn an answer gives it, and has come to rest. */
  const afterAnswer = (threadId: string) =>
    bb.follow(
      "sawyer",
      threadId,
      (next) =>
        settled(next) &&
        next.messages.some((message) =>
          message.parts.some(
            (part) => part.type === "row" && part.kind === "secrets.answered",
          ),
        ) &&
        // The echo model acknowledges the note and stops.
        JSON.stringify(next.messages.at(-1)!.parts).includes("Noted."),
    );
  const bash = async (threadId: string, command: string) =>
    String((await callTool(bb, threadId, "bash", { command })).call.output);
  /** A thread that has asked for secrets, and the request that made. */
  const asked = async (path?: string) => {
    // The threads work on one machine, so each test saves to a file of its own.
    const args = path === undefined ? ASK : { ...ASK, path };
    const thread = await newThread(bb);
    const { state, call } = await callTool(
      bb,
      thread.id,
      "request_secret",
      args,
    );
    expect(call.status).toBe("done");
    expect(state.requests).toHaveLength(1);
    return { thread, threadId: thread.id, state, request: state.requests[0]! };
  };

  it("records what is asked for, by name, and waits", async () => {
    const { threadId, state, request } = await asked();
    expect(request).toMatchObject({
      plugin: "secrets",
      kind: "secret",
      title: "The agent asks for OPENAI_API_KEY",
      data: { fields: ASK.secrets, purpose: ASK.purpose },
      actions: [{ id: "decline", label: "Don't give it" }],
      answer: "secrets.answer",
    });
    const data = request.data as { file: string; machine: string };
    expect(data.file).toMatch(/^\/.*\/\.env$/);
    expect(data.machine).not.toBe("");
    expect(state.status).toBe("waiting");

    // The same again is the same request.
    const again = await callTool(bb, threadId, "request_secret", ASK);
    expect(String(again.call.output)).toContain("already asked");
    expect(again.state.requests).toHaveLength(1);

    // A name that cannot be a variable, and a file outside the machine's home, are refused.
    for (const args of [
      { secrets: [{ name: "1-BAD NAME" }] },
      { ...ASK, path: "/etc/secrets.env" },
      { ...ASK, path: "../../../../../../../../tmp/x.env" },
    ]) {
      const refused = await callTool(bb, threadId, "request_secret", args);
      expect(refused.call.status).toBe("error");
      expect(refused.state.requests).toHaveLength(1);
    }
  });

  it("writes what is typed to the dotenv file and tells the agent only the names", async () => {
    const { threadId, request } = await asked("written.env");
    expect(
      (await answer(threadId, request.id, { values: { OPENAI_API_KEY: KEY } }))
        .status,
    ).toBe(200);
    const told = await afterAnswer(threadId);
    // What the agent was told is for the model alone and is not shown: the row, and the turn
    // the echo model took on being told, are what can be seen. The history is searched too.
    const text =
      JSON.stringify(told) +
      JSON.stringify(
        await bb.api("sawyer", "GET", `/api/v1/threads/${threadId}/history`),
      );
    expect(text).toContain("Sawyer gave: OPENAI_API_KEY");
    expect(told.requests).toEqual([]);
    // The row names the request it answers, so a client shows one thing, asked and then given.
    const rows = told.messages
      .flatMap((message) => message.parts)
      .filter((part) => part.type === "row");
    expect(rows.map((row) => row.data)).toEqual([
      expect.objectContaining({
        requestId: request.id,
        names: ["OPENAI_API_KEY"],
        saved: true,
      }),
    ]);
    // The value is nowhere in the thread, nor in the server's audit log.
    expect(text).not.toContain(KEY);
    const audit = JSON.stringify(
      await bb.api("sawyer", "GET", "/api/v1/audit"),
    );
    expect(audit).toContain("secrets.answer");
    expect(audit).toContain("[secret]");
    expect(audit).not.toContain(KEY);
    // It is answered once.
    expect(
      (await answer(threadId, request.id, { values: { OPENAI_API_KEY: KEY } }))
        .status,
    ).toBe(409);

    // Read back last: reading it is what puts it in the conversation.
    const file = await bash(
      threadId,
      "cat written.env; stat -c 'mode %a' written.env",
    );
    expect(file).toContain(`OPENAI_API_KEY='${KEY}'`);
    expect(file).toContain("mode 600");
  });

  it("takes one of two answers that cross, as from two tabs, and writes the file once", async () => {
    const { threadId, request } = await asked("crossed.env");
    const [first, second] = await Promise.all([
      answer(threadId, request.id, {
        values: { OPENAI_API_KEY: "sk-from-one-tab" },
      }),
      answer(threadId, request.id, {
        values: { OPENAI_API_KEY: "sk-from-the-other" },
      }),
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
    const won = first.status === 200 ? "sk-from-one-tab" : "sk-from-the-other";
    const told = await afterAnswer(threadId);
    const rows = told.messages
      .flatMap((message) => message.parts)
      .filter(
        (part) => part.type === "row" && part.kind === "secrets.answered",
      );
    expect(rows).toHaveLength(1);
    // Read back last: reading it is what puts it in the conversation.
    const file = await bash(threadId, "cat crossed.env");
    expect(file).toContain(`OPENAI_API_KEY='${won}'`);
    expect(file.match(/OPENAI_API_KEY=/g)).toHaveLength(1);
  });

  it("is given by a person and never by the agent or the host, which change nothing", async () => {
    const { threadId, request } = await asked("by-a-person.env");
    const input = {
      threadId,
      requestId: request.id,
      values: { OPENAI_API_KEY: KEY },
      keep: false,
    };
    const agent = {
      user: "sawyer",
      role: "owner" as const,
      door: "agent" as const,
      thread: threadId,
      person: false,
      via: [],
    };
    for (const caller of [agent, SYSTEM_CALLER]) {
      await expect(
        bb.app.call(caller, secrets.answer, input),
      ).rejects.toMatchObject({
        message: "Only a person can give a secret.",
      });
    }
    expect((await stateOf(threadId)).requests.map((one) => one.id)).toEqual([
      request.id,
    ]);
    expect(
      await bash(
        threadId,
        "test -e by-a-person.env && echo there || echo none",
      ),
    ).toContain("none");
  });

  it("keeps the other lines of a file that is there", async () => {
    const thread = await newThread(bb);
    await bash(
      thread.id,
      "mkdir -p conf && printf '# keys\\nexport A=old # first\\nB=keep\\n' > conf/.env.local",
    );
    const { state } = await callTool(bb, thread.id, "request_secret", {
      secrets: [{ name: "A" }, { name: "C" }],
      path: "conf/.env.local",
    });
    expect(state.requests[0]!.data).toMatchObject({
      fields: [
        { name: "A", description: null },
        { name: "C", description: null },
      ],
      purpose: null,
    });
    const sent = await answer(thread.id, state.requests[0]!.id, {
      values: { A: "it's new", C: KEY },
    });
    expect(sent.status).toBe(200);
    const told = await afterAnswer(thread.id);
    expect(JSON.stringify(told)).toContain("Sawyer gave: A, C");
    expect(JSON.stringify(told)).not.toContain(KEY);
    expect(await bash(thread.id, "cat conf/.env.local")).toContain(
      `# keys\nexport A="it's new" # first\nB=keep\nC='${KEY}'\n`,
    );
  });

  it("refuses names that were not asked for and values that are not one short line", async () => {
    const { threadId, request } = await asked("refused.env");
    for (const values of [
      {},
      { OPENAI_API_KEY: "" },
      { OPENAI_API_KEY: KEY, OTHER: KEY },
      { OPENAI_API_KEY: KEY, "BAD-NAME": KEY },
      { OPENAI_API_KEY: `${KEY}\nSECOND=line` },
      { OPENAI_API_KEY: KEY.padEnd(MAX_SECRET_CHARS + 1, "x") },
      { OPENAI_API_KEY: [KEY] },
    ]) {
      const refused = await answer(threadId, request.id, { values });
      expect(refused.status).toBe(400);
      // Whatever it says, it does not say the value back.
      expect(await refused.text()).not.toContain(KEY);
    }
    expect((await answer(threadId, request.id, {})).status).toBe(400);
    expect(
      (await answer(threadId, "s-none", { action: "decline" })).status,
    ).toBe(404);
    const state = await stateOf(threadId);
    expect(state.requests).toHaveLength(1);
    expect(JSON.stringify(state)).not.toContain(KEY);
    expect(await bash(threadId, "ls -a")).not.toContain("refused.env");
  });

  it("tells the agent when the person declines", async () => {
    const { threadId, request } = await asked("declined.env");
    expect(
      (await answer(threadId, request.id, { action: "decline" })).status,
    ).toBe(200);
    const told = await afterAnswer(threadId);
    expect(JSON.stringify(told.messages)).toContain(
      "Sawyer did not give: OPENAI_API_KEY",
    );
    expect(told.requests).toEqual([]);
    expect(await bash(threadId, "ls -a")).not.toContain("declined.env");
  });

  it("takes back what was asked for when the thread's work is stopped", async () => {
    const { threadId, request } = await asked();
    await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/stop`);
    expect((await stateOf(threadId)).requests).toEqual([]);
    expect(
      (await answer(threadId, request.id, { values: { OPENAI_API_KEY: KEY } }))
        .status,
    ).toBe(409);
  });
});
