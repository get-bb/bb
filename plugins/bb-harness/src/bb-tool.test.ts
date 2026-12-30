import { describe, expect, it } from "vitest";
import { BB_TOOL_NAME, createBbTool, createScopedBbTool } from "./bb-tool.js";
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
  return { tool, calls, call: caller(tool) };
}

function caller(tool: ReturnType<typeof createBbTool>) {
  return async function call(method: string, args?: unknown): Promise<Outcome> {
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
  };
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

describe("bb for plugin agents", () => {
  function review(sdk: () => unknown) {
    const tool = createScopedBbTool({
      sdk,
      threadOf: async () => OWN_THREAD,
      providerId: PROVIDER_ID,
      catalog: SDK_CATALOG,
    });
    return { tool, call: caller(tool) };
  }

  it("only advertises the reads it can dispatch, even with the full catalog supplied", async () => {
    const { tool, call } = review(() => undefined);
    expect(tool.tool.name).toBe(BB_TOOL_NAME);
    expect(tool.presenter).toBe(world().tool.presenter);
    const areas = await call("help");
    expect(areas.value).toContain(
      "projects (2), threadSections (1), threads (9)",
    );
    const threads = await call("help", "threads");
    const projects = await call("help", "projects");
    const sections = await call("help", "threadSections");
    const names = [projects, sections, threads].flatMap(({ text }) =>
      text
        .split("\n")
        .slice(1, -1)
        .map((line) => line.split("(")[0]),
    );
    expect(names.sort()).toEqual([
      "projects.get",
      "projects.list",
      "threadSections.list",
      "threads.childSummary",
      "threads.conversationOutline",
      "threads.count",
      "threads.experimental_backgroundTasks.list",
      "threads.get",
      "threads.list",
      "threads.listRunning",
      "threads.output",
      "threads.search",
    ]);
    const discovery = [
      tool.tool.description,
      areas.text,
      projects.text,
      threads.text,
      sections.text,
      (await call("help", "help")).text,
      (await call("help", {})).text,
      (await call("help", "threads.spwan")).text,
      (await call("threads.spwan")).text,
      (await call("help", "threads.get")).text,
      (await call("help", "projects.list")).text,
    ].join("\n");
    expect(discovery).toContain('args: "threads.list"');
    expect(discovery).not.toMatch(
      /bb-sdk|threads\.spawn|threads\.send|includeHidden|gitRemoteUrl|\binclude\b|hostId|plugins\.|settings/u,
    );
    expect((await call("help", "self")).isError).toBe(false);
    expect((await call("help", "threads.list")).text).toContain("100");
    expect(
      (await call("help", "threads.experimental_backgroundTasks")).text,
    ).not.toContain(".stop");
  });

  it("never touches the SDK for forbidden methods or their help", async () => {
    let accesses = 0;
    const { call } = review(() => {
      accesses++;
      return {};
    });
    for (const name of [
      "threads.spawn",
      "threads.send",
      "threads.fork",
      "threads.retry",
      "threads.queuedMessages.create",
      "threads.interactions.respond",
      "threads.events.list",
      "threads.experimental_backgroundTasks.stop",
      "threads.getPluginMetadata",
      "threads.timeline",
      "threads.storageFiles",
      "threads.pin",
      "threads.update",
      "projects.files",
      "projects.update",
      "environments.list",
      "hosts.list",
      "files.read",
      "terminals.input",
      "plugins.callService",
      "plugins.callRpc",
      "plugins.getSettings",
      "plugins.token",
      "system.config",
      "system.machineEnvironment",
      "experimental_people.me",
      "experimental_access.listCredentials",
      "constructor",
      "__proto__",
      "threads.get.call",
      "threads.constructor",
      "threads.futureRead",
    ]) {
      expect((await call(name, {})).isError, name).toBe(true);
      expect((await call("help", name)).isError, name).toBe(true);
    }
    expect(accesses).toBe(0);
  });

  it("reads context and statuses without passing through paths, remote URLs, metadata or nested search matches", async () => {
    const project = { id: OWN_PROJECT, name: "Review" };
    const thread = { id: OWN_THREAD, projectId: OWN_PROJECT, status: "active" };
    const fullProject = {
      ...project,
      gitRemoteUrl: "private",
      sources: [{ path: "private" }],
    };
    const fullThread = {
      ...thread,
      environmentPath: "private",
      pluginMetadata: { key: "private" },
    };
    const requests: unknown[] = [];
    const { call } = review(() => ({
      projects: { list: () => [fullProject], get: () => fullProject },
      threads: {
        get: () => fullThread,
        list: (args: unknown) => {
          requests.push(args);
          return [fullThread];
        },
        listRunning: () => [{ id: OWN_THREAD, hostId: "private" }],
        search: () => ({
          active: {
            total: 1,
            totalCapped: false,
            results: [{ thread: fullThread, matches: [{ text: "private" }] }],
          },
          archived: { total: 0, totalCapped: false, results: [] },
        }),
        output: () => ({ output: "Done", extra: "private" }),
        experimental_backgroundTasks: {
          list: () => ({
            backgroundTasks: [
              {
                itemId: "task",
                taskStatus: "running",
                description: "Review",
                taskType: "agent",
                script: "private",
              },
            ],
          }),
        },
      },
    }));
    const target = { threadId: OWN_THREAD };
    expect((await call("self")).value).toEqual({
      ...target,
      projectId: OWN_PROJECT,
    });
    expect((await call("projects.list")).value).toEqual([project]);
    expect(
      (await call("projects.get", { projectId: OWN_PROJECT })).value,
    ).toEqual(project);
    expect((await call("threads.get", target)).value).toEqual(thread);
    expect(
      (await call("threads.list", { projectId: OWN_PROJECT })).value,
    ).toEqual([thread]);
    expect(requests).toEqual([{ projectId: OWN_PROJECT, limit: 100 }]);
    expect((await call("threads.listRunning")).value).toEqual([
      { id: OWN_THREAD },
    ]);
    const search = await call("threads.search", { query: "review" });
    expect(search.value).toMatchObject({ active: { results: [{ thread }] } });
    expect(JSON.stringify(search)).not.toContain("private");
    expect((await call("threads.output", target)).value).toEqual({
      output: "Done",
    });
    expect(
      (await call("threads.experimental_backgroundTasks.list", target)).value,
    ).toEqual({
      backgroundTasks: [
        {
          itemId: "task",
          taskStatus: "running",
          description: "Review",
          taskType: "agent",
        },
      ],
    });
  });

  it("reviews sections, activity totals, child counts and conversation previews with the default catalog", async () => {
    const sections = [{ id: "sec_one", name: "Next" }];
    const counts = { total: 1, groups: [{ key: OWN_PROJECT, count: 1 }] };
    const children = { nonDeletedChildCount: 2, unarchivedDescendantCount: 1 };
    const preview = { messageSeq: 1, role: "user", preview: "Review this" };
    const call = caller(
      createScopedBbTool({
        threadOf: async () => OWN_THREAD,
        providerId: PROVIDER_ID,
        sdk: () => ({
          threadSections: { list: () => sections },
          threads: {
            count: () => counts,
            childSummary: () => children,
            conversationOutline: () => ({
              items: [{ ...preview, details: "private" }],
            }),
          },
        }),
      }),
    );
    const target = { threadId: OWN_THREAD };
    expect((await call("threadSections.list")).value).toEqual(sections);
    expect(
      (await call("threads.count", { groupBy: "project", status: "active" }))
        .value,
    ).toEqual(counts);
    expect((await call("threads.childSummary", target)).value).toEqual(
      children,
    );
    expect(
      (await call("threads.conversationOutline", { ...target, role: "user" }))
        .value,
    ).toEqual({ items: [preview] });
  });

  it("rejects expansions, non-id paths and invalid fields before dispatch and hides raw SDK errors", async () => {
    const calls: unknown[] = [];
    function read(args: unknown) {
      calls.push(args);
      throw new Error("private");
    }
    const { call } = review(() => ({
      projects: { list: read, get: read },
      threads: { list: read, get: read, count: read, output: read },
    }));
    for (const [name, args] of [
      ["projects.list", { include: "threads" }],
      ["projects.get", { projectId: "../settings" }],
      ["threads.get", { threadId: OWN_THREAD, include: "host" }],
      ["threads.list", { includeHidden: true }],
      ["threads.list", { constructor: "invalid" }],
      ["threads.count", { groupBy: "host" }],
      ["threads.output", { threadId: "id?query" }],
      ["threads.output", { threadId: 5 }],
    ] as const) {
      expect((await call(name, args)).isError, name).toBe(true);
    }
    expect(calls).toEqual([]);
    const failure = await call("threads.output", { threadId: OWN_THREAD });
    expect(failure.isError).toBe(true);
    expect(failure.text).not.toContain("private");
    expect(calls).toEqual([{ threadId: OWN_THREAD }]);
  });
});
