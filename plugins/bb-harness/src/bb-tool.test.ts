import { describe, expect, it } from "vitest";
import { BB_TOOL_NAME, createBbTool } from "./bb-tool.js";
import { PROVIDER_ID } from "./declaration.js";
import { SDK_CATALOG } from "./sdk-catalog.js";
import { systemPromptFor } from "./system-prompt.js";

const OWN_THREAD = "thr_own";
const OWN_PROJECT = "proj_own";

const MENTION = {
  start: 0,
  end: 3,
  resource: { kind: "thread", label: "one", threadId: "thr_one" },
};

interface Outcome {
  isError: boolean;
  text: string;
  value: unknown;
}

function world(ownThreadId: string | undefined = OWN_THREAD) {
  const calls: { method: string; args: unknown }[] = [];
  const record = (method: string, result: unknown) => (args: unknown) => {
    calls.push({ method, args });
    return Promise.resolve(result);
  };
  const sdk = {
    threads: {
      get: ({ threadId }: { threadId: string }) =>
        Promise.resolve({ id: threadId, projectId: OWN_PROJECT }),
      spawn: record("threads.spawn", { id: "thr_child" }),
      send: record("threads.send", { ok: true, delivery: "sent" }),
      list: record("threads.list", []),
    },
    environments: { list: record("environments.list", []) },
  };
  const tool = createBbTool({
    sdk: () => sdk,
    threadOf: () => Promise.resolve(ownThreadId),
    providerId: PROVIDER_ID,
  });
  async function call(method: string, args?: unknown): Promise<Outcome> {
    const result = (await tool.tool.execute(
      (args === undefined ? { method } : { method, args }) as never,
      { conversationId: "conversation" } as never,
      {} as never,
    )) as {
      isError?: boolean;
      output: { text: string }[];
      structuredOutput?: unknown;
    };
    return {
      isError: result.isError === true,
      text: result.output.map((part) => part.text).join(""),
      value: result.structuredOutput,
    };
  }
  return { tool, calls, call };
}

describe("what the bb tool fills in for a thread it starts or writes to", () => {
  it("starts a thread under this one from a prompt alone: in this thread's project, with no environment asked for", async () => {
    const { call, calls } = world();
    const started = await call("threads.spawn", {
      parentThreadId: OWN_THREAD,
      title: "A child",
      prompt: "do the thing",
    });
    expect(started).toMatchObject({
      isError: false,
      value: { id: "thr_child" },
    });
    expect(calls).toEqual([
      {
        method: "threads.spawn",
        args: {
          parentThreadId: OWN_THREAD,
          title: "A child",
          prompt: "do the thing",
          projectId: OWN_PROJECT,
          environment: { type: "project-default" },
        },
      },
    ]);
  });

  it("fills in the environment for a thread named to be of this provider, and keeps a project and an environment that were given", async () => {
    const { call, calls } = world();
    await call("threads.spawn", { providerId: PROVIDER_ID, prompt: "a root" });
    await call("threads.spawn", {
      parentThreadId: OWN_THREAD,
      projectId: "proj_other",
      environment: { type: "reuse", environmentId: "env_1" },
      input: [{ type: "text", text: "with items" }],
    });
    expect(calls.map((entry) => entry.args)).toEqual([
      {
        providerId: PROVIDER_ID,
        prompt: "a root",
        projectId: OWN_PROJECT,
        environment: { type: "project-default" },
      },
      {
        parentThreadId: OWN_THREAD,
        projectId: "proj_other",
        environment: { type: "reuse", environmentId: "env_1" },
        input: [{ type: "text", text: "with items", mentions: [] }],
      },
    ]);
  });

  it("picks no environment for a thread of another provider, or one that may be: the call is refused and says how to see the choices", async () => {
    const { call, calls } = world();
    for (const args of [
      { parentThreadId: OWN_THREAD, providerId: "claude-code", prompt: "x" },
      { prompt: "a root thread of the project's own provider" },
      { parentThreadId: "thr_another", prompt: "under another thread" },
    ]) {
      const refused = await call("threads.spawn", args);
      expect(refused.isError, JSON.stringify(args)).toBe(true);
      expect(refused.text).toContain("args.environment: missing");
      expect(refused.text).not.toContain("args.projectId");
      expect(refused.text).toContain(
        `await tools.${BB_TOOL_NAME}({ method: "help", args: "threads.spawn" })`,
      );
    }
    expect(calls).toEqual([]);
  });

  it("sends a prompt as one text item in mode auto, marked as sent by this thread", async () => {
    const { call, calls } = world();
    await call("threads.send", { threadId: "thr_child", prompt: "and then" });
    await call("threads.send", {
      threadId: "thr_child",
      mode: "steer",
      senderThreadId: "thr_someone",
      input: [
        { type: "text", text: "no mentions given" },
        { type: "text", text: "one given", mentions: [MENTION] },
        { type: "image", url: "https://example.test/a.png" },
      ],
    });
    expect(calls.map((entry) => entry.args)).toEqual([
      {
        threadId: "thr_child",
        input: [{ type: "text", text: "and then", mentions: [] }],
        mode: "auto",
        senderThreadId: OWN_THREAD,
      },
      {
        threadId: "thr_child",
        mode: "steer",
        senderThreadId: "thr_someone",
        input: [
          { type: "text", text: "no mentions given", mentions: [] },
          { type: "text", text: "one given", mentions: [MENTION] },
          { type: "image", url: "https://example.test/a.png" },
        ],
      },
    ]);
  });

  it("refuses a prompt beside an input, and a send with neither, without guessing", async () => {
    const { call, calls } = world();
    const both = await call("threads.send", {
      threadId: "thr_child",
      prompt: "one",
      input: [{ type: "text", text: "two", mentions: [] }],
    });
    expect(both.isError).toBe(true);
    expect(both.text).toContain("args.prompt: not a known field");
    const neither = await call("threads.send", { threadId: "thr_child" });
    expect(neither.isError).toBe(true);
    expect(neither.text).toContain("args.input: missing");
    expect(neither.text).not.toContain("args.mode");
    expect(calls).toEqual([]);
  });

  it("asks for a page of 100 from a list that must be told its length, and keeps a length that was given", async () => {
    const { call, calls } = world();
    await call("threads.list", { parentThreadId: OWN_THREAD });
    await call("threads.list", { threadIds: ["thr_a", "thr_b"], limit: 2 });
    await call("environments.list", { projectId: OWN_PROJECT });
    expect(calls).toEqual([
      {
        method: "threads.list",
        args: { parentThreadId: OWN_THREAD, limit: 100 },
      },
      {
        method: "threads.list",
        args: { threadIds: ["thr_a", "thr_b"], limit: 2 },
      },
      {
        method: "environments.list",
        args: { projectId: OWN_PROJECT, limit: 100 },
      },
    ]);
    expect(String((await call("help", "environments.list")).value)).toContain(
      "\n\nLeft out, `limit` is 100: a list that long may go on, from `offset: 100`.",
    );
    const none = await call("threads.list");
    expect(none.isError).toBe(true);
    expect(none.text).toContain("args: missing");
  });

  it("runs the calls the system prompt shows as they are written", async () => {
    const { call, calls } = world();
    const example = /```js\n([\s\S]*?)\n```/u.exec(
      systemPromptFor("code-only"),
    )?.[1];
    expect(example).toContain("threads.spawn");
    expect(example).toContain("threads.send");
    const run = new Function(
      "tools",
      `return (async () => {\n${example}\n})();`,
    ) as (tools: unknown) => Promise<void>;
    await run({
      bb: async (input: { method: string; args?: unknown }) => {
        const outcome = await call(input.method, input.args);
        if (outcome.isError) {
          throw new Error(outcome.text);
        }
        return outcome.value;
      },
    });
    expect(calls).toEqual([
      {
        method: "threads.spawn",
        args: {
          parentThreadId: OWN_THREAD,
          title: "...",
          prompt: "...",
          projectId: OWN_PROJECT,
          environment: { type: "project-default" },
        },
      },
      {
        method: "threads.send",
        args: {
          threadId: "thr_child",
          input: [{ type: "text", text: "more ...", mentions: [] }],
          mode: "auto",
          senderThreadId: OWN_THREAD,
        },
      },
    ]);
  });
});

describe("asking the bb tool for help", () => {
  it("tells the whole of one method's arguments, what it returns and what the tool fills in", async () => {
    const { call, calls } = world();
    const spawn = await call("help", "threads.spawn");
    expect(spawn.isError).toBe(false);
    const told = String(spawn.value);
    expect(told.startsWith("threads.spawn(args)\nStart a thread")).toBe(true);
    for (const part of [
      "\n  prompt: string;\n",
      '\n    type: "project-default";\n',
      '\n        kind: "new";\n',
      "\nReturns: { id: string; projectId: string;",
      "Left out, `projectId` is this thread's",
    ]) {
      expect(told, part).toContain(part);
    }
    expect(spawn.text).toContain(
      "more characters; the script has the whole value",
    );
    const send = String((await call("help", " threads.send ")).value);
    expect(send).toContain(
      '\n  mode: "auto" | "queue-if-active" | "start" | "steer" | "steer-if-active" | "steer-if-supported";\n',
    );
    expect(send).toContain('`prompt: "..."` is taken as an `input`');
    expect(send).not.toContain("ThreadSendArgs");
    const plain = String((await call("help", "threads.output")).value);
    expect(plain).toBe(
      "threads.output(args)\n\nargs:\n{\n  threadId: string;\n}\n\nReturns: ThreadOutputResponse",
    );
    expect(calls).toEqual([]);
  });

  it("lists the methods of an area a line each, and the areas when asked for nothing", async () => {
    const { call } = world(undefined);
    const hosts = String((await call("help", "hosts")).value).split("\n");
    const inHosts = SDK_CATALOG.methods.filter(
      (method) => method.area === "hosts",
    );
    expect(hosts[0]).toBe(
      `${inHosts.length} methods of hosts, with the fields each takes:`,
    );
    expect(hosts).toContain("hosts.get(args: { hostId, includeRemoved? })");
    expect(hosts).toHaveLength(inHosts.length + 2);
    const nested = String((await call("help", "threads.queuedMessages")).value);
    expect(nested).toContain("\nthreads.queuedMessages.list(args: { ");
    expect(nested).not.toContain("\nthreads.get(");
    const blocked = String((await call("help", "realtime")).value);
    expect(blocked).toContain("(cannot be called from a script)");
    const self = await call("help", "self");
    expect(self.isError).toBe(false);
    expect(self.value).toBe(
      'self()\nThis thread\'s own ids. It takes no args: { method: "self" }.\n\nReturns: { threadId: string; projectId: string | null; }',
    );
    expect(String((await call("help", "help")).value)).toContain(
      '{ method: "help", args: "threads.spawn" }',
    );
    const areas = await call("help");
    expect(areas.isError).toBe(false);
    expect(String(areas.value)).toMatch(
      /The areas, with how many methods each has: environments \(\d+\), .*threads \(\d+\)/u,
    );
  });

  it("answers a name it does not know with the nearest ones, and never takes help or self for a method of the SDK", async () => {
    const { call } = world();
    const unknown = await call("help", "threads.spwan");
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toMatch(
      /^There is no bb SDK method or area "threads\.spwan"\. The nearest names are: threads\.spawn,/u,
    );
    const wrong = await call("help", { method: "threads.spawn" });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toContain('{ method: "help", args: "threads.spawn" }');
    expect(
      SDK_CATALOG.methods.filter(
        (method) => method.name === "help" || method.name === "self",
      ),
    ).toEqual([]);
    expect((await call("self")).value).toEqual({
      threadId: OWN_THREAD,
      projectId: OWN_PROJECT,
    });
  });
});
