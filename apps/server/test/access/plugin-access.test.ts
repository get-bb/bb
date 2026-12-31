import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getOwnerUserId } from "@bb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  addPerson,
  agentOf,
  give,
  ownerOf,
  type TestCaller,
  type TestPerson,
} from "../helpers/people.js";
import {
  seedProjectWithSource,
  seedThread,
  seedThreadFixture,
} from "../helpers/seed.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";

const contracts = `
  import { z } from "zod";
  import { defineService, event, hook, method, state } from "@get-bb/plugin";
  const thread = z.object({ threadId: z.string() });
  export const Notes = defineService("notes", {
    secret: method({ output: z.string() }),
    mine: method({ output: z.string(), access: "everyone" }),
    whose: method({ output: z.unknown(), access: "everyone" }),
    threads: method({ output: z.array(z.string()), access: "everyone" }),
    own: method({ output: z.array(z.string()), access: "everyone" }),
    later: method({ output: z.array(z.string()), access: "everyone" }),
    write: method({ input: thread, output: z.string(), access: { thread: "editor" }, alias: "writeNote" }),
    ofThread: state({ id: z.string(), output: z.string(), access: { thread: "viewer" } }),
    many: state({
      input: z.object({ keys: z.array(z.string()) }),
      output: z.record(z.string(), z.string()),
      keyTags: () => [],
      access: { thread: "viewer" },
    }),
    vague: method({ input: z.object({ note: z.string() }), output: z.string(), access: { thread: "viewer" } }),
    checked: method({ input: z.object({ project: z.string() }), output: z.string(), access: "everyone" }),
    announce: method({ input: thread }),
    question: hook({ output: z.array(z.string()) }),
    wrapped: hook({ waterfall: true, output: z.array(z.string()) }),
    asked: method({ output: z.unknown(), access: "everyone" }),
    said: event(thread, { access: { thread: "viewer" } }),
    whispered: event(thread),
    mineToo: method({ output: z.string(), access: "own" }),
    remember: method({ access: "own" }),
    remembered: event(z.object({}), { access: "own" }),
    asAgent: method({ input: thread, output: z.array(z.string()) }),
    asPerson: method({ input: z.object({ person: z.string() }), output: z.array(z.string()) }),
  });
  export const Relay = defineService("relay", {
    whose: method({ output: z.unknown(), access: "everyone" }),
    secret: method({ output: z.string(), access: "everyone" }),
  });
`;
const notes = `
  import { z } from "zod";
  import { definePlugin } from "@get-bb/plugin/server";
  import { Agents, Cli, Http, Mentions, People, Threads } from "@get-bb/plugin";
  import { Notes } from "./contracts.ts";
  export default definePlugin({
    inject: [Agents, Cli, Http, Mentions, People, Threads],
    provides: [Notes],
    apply(ctx) {
      ctx.on("agents/instructions", ({ readers }) =>
        "readers: " + JSON.stringify(readers ?? "only the owner"));
      const ids = async () => (await ctx.threads.list({})).map(({ id }) => id).sort();
      const who = async (call) => {
        const me = await ctx.people.me();
        return { user: call.user, thread: call.thread, name: me === null ? null : me.name };
      };
      const provided = ctx.provide(Notes, {
        secret: () => "secret",
        mine: () => "mine",
        whose: who,
        threads: ids,
        own: () => ctx.ownWork(ids),
        later: () => new Promise((resolve, reject) => setTimeout(() => ids().then(resolve, reject), 5)),
        write: ({ threadId }) => "wrote " + threadId,
        ofThread: (id) => "note of " + id,
        many: ({ keys }) => Object.fromEntries(keys.map((key) => [key, "note of " + key])),
        vague: ({ note }) => note,
        async checked({ project }) {
          await ctx.people.require("editor", { project });
          return String(await ctx.people.role({ project }));
        },
        async announce({ threadId }) {
          await provided.emit("said", { threadId });
          await provided.emit("whispered", { threadId });
        },
        mineToo: async () => (await ctx.people.me())?.name ?? "nobody",
        async asked() {
          return {
            listener: await provided.listeners("question")[0](),
            serial: await provided.serial("question"),
            parallel: (await provided.parallel("question"))[0],
            waterfall: await provided.waterfall("wrapped", undefined, ids),
          };
        },
        async remember() { await provided.emit("remembered", {}); },
        asAgent: ({ threadId }) => ctx.people.actAs({ thread: threadId }, ids),
        asPerson: ({ person }) => ctx.people.actAs(person, ids),
      });
      ctx.http.route("GET", "/open", async (context) => context.json(await ctx.people.me()), { access: "everyone" });
      ctx.http.route("GET", "/closed", (context) => context.json("closed"));
      ctx.cli.register({
        name: "notes", summary: "Notes", access: "everyone",
        run: async (argv, call) => ({ exitCode: 0, stdout: JSON.stringify([call.threadId ?? null, await ids()]) }),
      });
      const tool = (name, access) => ctx.agents.tool({
        name, description: name, input: z.object({}), ...access, execute: async () => JSON.stringify(await ids()),
      });
      tool("notes_open", { access: "everyone" });
      tool("notes_closed", {});
      const mention = (id, access) => ctx.mentions.register({
        id, label: id, ...access,
        search: async () => (await ids()).map((thread) => ({ id: thread, title: thread })),
        resolve: async (thread) => ({ context: "about " + (await ctx.threads.get(thread)).id }),
      });
      mention("open", { access: "everyone" });
      mention("closed", {});
    },
  });
`;
const relay = `
  import { definePlugin } from "@get-bb/plugin/server";
  import { People } from "@get-bb/plugin";
  import { Notes, Relay } from "./contracts.ts";
  export default definePlugin({
    inject: [Notes, People],
    provides: [Relay],
    apply(ctx) {
      const nobody = async () => ((await ctx.people.me()) === null ? ["its own"] : ["the caller's"]);
      ctx.on("notes/question", nobody);
      ctx.on("notes/wrapped", async (_, next) => [...(await nobody()), ...(await next())]);
      ctx.provide(Relay, { whose: () => ctx.notes.whose(), secret: () => ctx.notes.secret() });
    },
  });
`;
const silent = `
  import { definePlugin } from "@get-bb/plugin/server";
  import { Agents, defineService, method } from "@get-bb/plugin";
  import { z } from "zod";
  const Silent = defineService("silent", { ask: method({ output: z.string() }) });
  export default definePlugin({
    inject: [Agents],
    provides: [Silent],
    apply(ctx) {
      ctx.provide(Silent, { ask: () => "answer" });
      ctx.on("agents/instructions", () => "what only the owner should read");
    },
  });
`;
const provider = `
  export default function plugin(bb) {
    bb.providers.register({
      id: "robot",
      displayName: "Robot",
      capabilities: {
        supportsServiceTier: false,
        supportsNativeUserQuestion: false,
        fork: "none",
        supportsManualCompaction: false,
        supportsThreadArchive: false,
        supportsThreadRename: false,
        permissionModes: ["full"],
        reasoningLevels: ["none"],
      },
      composerActions: [],
    });
    const any = { "~standard": { version: 1, vendor: "test", validate: (value) => ({ value }) } };
    bb.rpc.register({ signIn: { input: any, output: any } }, { signIn: () => "signed in" });
  }
`;
const providerHost = `
  const schema = { "~standard": { version: 1, vendor: "test", validate: (value) => ({ value }) } };
  export default {
    experimental_apiVersion: 1,
    contract: { ping: { input: schema, output: schema } },
    handlers: { ping: (input) => input },
  };
`;

let server: RunningTestServer;
let workDir: string;
let sam: TestPerson;
let owner: TestCaller;
let shared: string;
let hidden: string;
let project: string;
let otherProject: string;

async function install(id: string, source: string, manifest: object = {}) {
  const dir = join(workDir, id);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: `bb-plugin-${id}`,
      version: "0.1.0",
      type: "module",
      bb: {
        name: id,
        description: "Access fixture.",
        branding: { icon: "Zap" },
        server: "./server.ts",
        ...manifest,
      },
    }),
  );
  await writeFile(join(dir, "contracts.ts"), contracts);
  await writeFile(join(dir, "server.ts"), source);
  await writeFile(join(dir, "host.ts"), providerHost);
  const installed = await server.pluginService.installPath(dir);
  expect([installed.status, installed.statusDetail]).toEqual(["running", null]);
}

const ask = async (
  caller: TestCaller,
  member: string,
  rest: object = {},
  service = "notes",
) => {
  const { status, body } = await caller.call("POST", "/plugins/services/call", {
    service,
    member,
    ...rest,
  });
  return status === 200 ? body.result : [status, body.error.code];
};

const listen = async (caller: TestCaller) => {
  const heard: string[] = [];
  const socket = new WebSocket(`${server.baseUrl.replace("http", "ws")}/ws`, {
    headers: caller.headers,
  });
  socket.on("message", (data) => {
    const message = JSON.parse(String(data));
    if (message.type === "plugin-signal") heard.push(message.channel);
  });
  await new Promise((resolve) => socket.once("open", resolve));
  return { heard, close: () => socket.close() };
};

beforeAll(async () => {
  server = await startTestServer();
  workDir = await mkdtemp(join(tmpdir(), "bb-plugin-access-"));
  server.pluginService.bindSdk({ baseUrl: server.baseUrl });
  await install("notes", notes);
  await install("relay", relay);
  await install("silent", silent);
  await install("robot", provider, {
    host: "./host.ts",
    experimental_providers: [
      { kind: "agent", id: "robot", displayName: "Robot" },
    ],
  });
  const fixture = seedThreadFixture(server);
  project = fixture.project.id;
  shared = fixture.thread.id;
  otherProject = seedProjectWithSource(server.deps, {
    hostId: fixture.host.id,
    name: "Other",
    path: "/tmp/other",
  }).project.id;
  hidden = seedThread(server.deps, { projectId: otherProject }).id;
  sam = addPerson(server, "Sam");
  give(server.db, sam.id, "project", project, "editor");
  owner = ownerOf(server);
});

afterAll(async () => {
  await server.pluginService.stop();
  await rm(workDir, { recursive: true, force: true });
  await server.close();
});

describe("a plugin that several people use", () => {
  it("has the rights of whoever called it, also later and in another plugin", async () => {
    expect(await ask(owner, "threads")).toEqual([hidden, shared].sort());
    expect(await ask(sam, "threads")).toEqual([shared]);
    expect(await ask(sam, "later")).toEqual([shared]);
    expect(await ask(sam, "own")).toEqual([hidden, shared].sort());
    const samself = { user: sam.id, thread: null, name: "Sam" };
    expect(await ask(sam, "whose")).toEqual(samself);
    expect(await ask(sam, "whose", {}, "relay")).toEqual(samself);
    expect(await ask(agentOf(server, hidden), "whose", {}, "relay")).toEqual(
      expect.objectContaining({
        user: getOwnerUserId(server.db),
        thread: hidden,
      }),
    );
    const [mine, theirs] = await Promise.all([
      ask(owner, "threads"),
      ask(sam, "threads"),
    ]);
    expect([mine.length, theirs.length]).toEqual([2, 1]);
  });

  it("asks other plugins as their own work, and goes on for the caller", async () => {
    for (const [caller, threads] of [
      [sam, [shared]],
      [owner, [hidden, shared].sort()],
    ] as const)
      expect(await ask(caller, "asked")).toEqual({
        listener: ["its own"],
        serial: ["its own"],
        parallel: ["its own"],
        waterfall: ["its own", ...threads],
      });
  });

  it("answers others only where its author said so", async () => {
    expect(await ask(owner, "secret")).toBe("secret");
    expect(await ask(sam, "secret")).toEqual([403, "forbidden"]);
    expect(await ask(sam, "mine")).toBe("mine");
    // The author of relay chose to pass it on.
    expect(await ask(sam, "secret", {}, "relay")).toBe("secret");
    expect(await ask(sam, "ask", {}, "silent")).toEqual([403, "forbidden"]);
  });

  it("checks the role on what the call names, under its new and its old name", async () => {
    const write = (threadId: string) => ({ input: { threadId } });
    expect(await ask(sam, "write", write(shared))).toBe(`wrote ${shared}`);
    expect(await ask(sam, "write", write(hidden))).toEqual([404, "not_found"]);
    expect(
      (
        await sam.call("POST", "/plugins/notes/rpc/writeNote", {
          threadId: hidden,
        })
      ).status,
    ).toBe(404);
    expect(await ask(sam, "ofThread", { id: shared })).toBe(
      `note of ${shared}`,
    );
    expect(await ask(sam, "ofThread", { id: hidden })).toEqual([
      404,
      "not_found",
    ]);
    expect(
      await ask(sam, "many", { input: { keys: [shared, hidden] } }),
    ).toEqual([404, "not_found"]);
    expect(await ask(sam, "vague", { input: { note: shared } })).toEqual([
      403,
      "forbidden",
    ]);
    const checked = (id: string) => ({ input: { project: id } });
    expect(await ask(sam, "checked", checked(project))).toBe("editor");
    expect(await ask(sam, "checked", checked(otherProject))).toEqual([
      404,
      "not_found",
    ]);
    const kim = addPerson(server, "Kim");
    give(server.db, kim.id, "project", project, "viewer");
    expect(await ask(kim, "write", write(shared))).toEqual([403, "forbidden"]);
    expect(await ask(kim, "ofThread", { id: shared })).toBe(
      `note of ${shared}`,
    );
  });

  it("sends something of one person only to them", async () => {
    const [mine, theirs] = await Promise.all([listen(owner), listen(sam)]);
    expect(await ask(sam, "mineToo")).toBe("Sam");
    await ask(sam, "remember");
    await ask(owner, "announce", { input: { threadId: shared } });
    await expect
      .poll(() => theirs.heard)
      .toEqual(["svc.notes.remembered", "svc.notes.said"]);
    await expect.poll(() => mine.heard).toContain("svc.notes.said");
    expect(mine.heard).not.toContain("svc.notes.remembered");
    mine.close();
    theirs.close();
  });

  it("keeps the instructions of a plugin that never thought of other people from their agents", () => {
    const told = (threadId: string, projectId: string) =>
      server.pluginService
        .listInstructionContributions()
        .find(({ pluginId }) => pluginId === "silent")
        ?.provider({ threadId, projectId });
    expect(told(hidden, otherProject)).toBe("what only the owner should read");
    expect(told(shared, project)).toBeNull();
  });

  it("knows who can read an agent's instructions", async () => {
    const told = (threadId: string, projectId: string) =>
      server.pluginService
        .listInstructionContributions()
        .find(({ pluginId }) => pluginId === "notes")
        ?.provider({ threadId, projectId });
    expect(told(hidden, otherProject)).toBe('readers: "only the owner"');
    expect(told(shared, project)).toBe(
      'readers: {"person":null,"project":true}',
    );
  });

  it("works later with the rights of one person or one agent", async () => {
    const as = (member: string, input: object) => ask(owner, member, { input });
    expect(await as("asPerson", { person: sam.id })).toEqual([shared]);
    expect(await as("asPerson", { person: "usr_gone" })).toEqual([
      403,
      "forbidden",
    ]);
    expect(await as("asAgent", { threadId: shared })).toEqual([shared]);
    expect(await as("asAgent", { threadId: hidden })).toEqual(
      [hidden, shared].sort(),
    );
  });

  it("sends an event only to those who can see what it is about", async () => {
    const [mine, theirs] = await Promise.all([listen(owner), listen(sam)]);
    await ask(owner, "announce", { input: { threadId: shared } });
    await ask(owner, "announce", { input: { threadId: hidden } });
    const [said, whispered] = ["svc.notes.said", "svc.notes.whispered"];
    await expect
      .poll(() => mine.heard)
      .toEqual([said, whispered, said, whispered]);
    await expect.poll(() => theirs.heard).toEqual([said]);
    mine.close();
    theirs.close();
  });

  it("opens routes, commands and mentions by the same rule", async () => {
    expect(
      (await sam.call("GET", "/plugins/notes/http/open")).body,
    ).toMatchObject({ id: sam.id, isOwner: false });
    expect((await sam.call("GET", "/plugins/notes/http/closed")).status).toBe(
      403,
    );
    expect((await owner.call("GET", "/plugins/notes/http/closed")).body).toBe(
      "closed",
    );
    const run = async (caller: TestCaller, threadId?: string) =>
      (
        await caller.call("POST", "/plugins/notes/cli", {
          argv: [],
          ...(threadId === undefined ? {} : { threadId }),
        })
      ).body;
    expect(JSON.parse((await run(sam)).stdout)).toEqual([null, [shared]]);
    const search = async (caller: TestCaller) =>
      String((await caller.call("GET", "/plugins/mentions/search?q=x")).body);
    expect(await search(sam)).not.toContain(hidden);
    expect(await search(sam)).not.toContain('"closed"');
    expect(await search(owner)).toContain(hidden);
    expect(
      await server.pluginService.resolveMention({
        pluginId: "notes",
        itemId: `open:${hidden}`,
        sender: { kind: "person", userId: sam.id },
      }),
    ).toEqual({ ok: false, error: "Thread not found" });
    expect(
      await server.pluginService.resolveMention({
        pluginId: "notes",
        itemId: `open:${hidden}`,
        sender: null,
      }),
    ).toMatchObject({ ok: true, context: `about ${hidden}` });
  });

  it("gives the agent of a shared thread only what everyone there has", async () => {
    const tool = async (name: string, threadId: string) => {
      const found = server.pluginService.findAgentTool(name)!;
      const { success, contentItems } =
        await server.pluginService.invokeAgentTool({
          ...found,
          input: {},
          ctx: {
            threadId,
            projectId: project,
            callId: "call",
            signal: new AbortController().signal,
          },
        });
      return [success, JSON.stringify(contentItems)];
    };
    expect(await tool("notes_open", shared)).toEqual([
      true,
      expect.not.stringContaining(hidden),
    ]);
    expect(await tool("notes_open", hidden)).toEqual([
      true,
      expect.stringContaining(hidden),
    ]);
    expect(await tool("notes_closed", shared)).toEqual([
      false,
      expect.stringContaining("only for the owner"),
    ]);
    expect((await tool("notes_closed", hidden))[0]).toBe(true);
    expect(await ask(agentOf(server, shared), "threads")).toEqual([shared]);
    expect(await ask(agentOf(server, shared), "secret")).toEqual([
      403,
      "forbidden",
    ]);
    // Something of one person is out of reach where several people write.
    expect(await ask(agentOf(server, shared), "whose")).toEqual([
      403,
      "forbidden",
    ]);
  });

  it("shows everyone the forms of a provider, and keeps its calls for the owner", async () => {
    const { plugins } = (await sam.call("GET", "/plugins")).body;
    expect(plugins.map(({ id }: { id: string }) => id)).toContain("robot");
    const signIn = (caller: TestCaller) =>
      caller.call("POST", "/plugins/robot/rpc/signIn", {});
    expect((await signIn(sam)).status).toBe(403);
    expect((await signIn(owner)).status).toBe(200);
  });

  it("lets the owner close a plugin, or open one whose author said nothing", async () => {
    const seen = async () =>
      (await sam.call("GET", "/plugins/shell-summary")).body.plugins
        .map(({ id }: { id: string }) => id)
        .filter((id: string) => ["notes", "relay", "silent"].includes(id))
        .sort();
    expect(await seen()).toEqual(["notes", "relay"]);
    server.pluginService.setAudience("silent", "everyone");
    server.pluginService.setAudience("notes", "owner");
    expect(await seen()).toEqual(["relay", "silent"]);
    expect(await ask(sam, "ask", {}, "silent")).toBe("answer");
    expect(await ask(sam, "mine")).toEqual([403, "forbidden"]);
    expect(await ask(owner, "mine")).toBe("mine");
    server.pluginService.setAudience("notes", "everyone");
    expect(await ask(sam, "mine")).toBe("mine");
    expect(await ask(sam, "secret")).toEqual([403, "forbidden"]);
  });
});
