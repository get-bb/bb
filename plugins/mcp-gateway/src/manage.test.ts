import { serve } from "@hono/node-server";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { experimental_BbHttpError } from "@get-bb/plugin-sdk";
import type { JsonValue } from "@get-bb/plugin-sdk";
import { generateKeyPairSync } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { approvalPayloadSchema, secretPayloadSchema } from "./cards.js";
import type { FoundServer, ImportService } from "./import/contract.js";
import type { SignInPrompt } from "./manage.js";
import { EXPERIMENT_KEY, setUpGateway } from "./server.js";
import { connectionSchema } from "./service.js";
import { createFakeServer } from "./testing/fake-server.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const KEY = "sk_test_9fQ2mZr7Lw4Hx8Np1Vb6";

async function listen(requireKey?: string): Promise<string> {
  const fake = createFakeServer({
    mode: "modern",
    ...(requireKey === undefined
      ? {}
      : {
          requireHeader: {
            name: "authorization",
            value: `Bearer ${requireKey}`,
          },
        }),
  });
  const server = serve({
    fetch: (request) => fake.fetch(request),
    port: 0,
    hostname: "127.0.0.1",
  });
  await new Promise((resolve) => server.once("listening", resolve));
  cleanups.push(async () => {
    await fake.close();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/mcp`;
}

const THREADS: Record<string, string> = {
  thr_a1: "proj_a",
  thr_a2: "proj_a",
  thr_b1: "proj_b",
};

function load(
  options: {
    imports?: ImportService;
    signInPrompt?: SignInPrompt;
    files?: Record<string, string>;
  } = {},
) {
  const host = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    loopbackBaseUrl: "http://127.0.0.1:4000",
    experiments: [EXPERIMENT_KEY],
  });
  cleanups.push(() => host.harness.lifecycle.dispose());
  host.harness.sdk.stub("projects.list", () => [
    { id: "proj_a", name: "Alpha project" },
    { id: "proj_b", name: "Beta project" },
  ]);
  host.harness.sdk.stub("system.config", () => ({ primaryHostId: "host_bee" }));
  host.harness.sdk.stub("hosts.list", () => [
    { id: "host_bee", name: "bee", status: "connected" },
  ]);
  host.harness.sdk.stub("hosts.get", () => ({
    id: "host_bee",
    name: "bee",
    status: "connected",
  }));
  host.harness.sdk.stub("hosts.directory", () => ({ directory: "/home/me" }));
  host.harness.sdk.stub("files.read", (raw: unknown) => {
    const { path } = z.object({ path: z.string() }).parse(raw);
    const content = options.files?.[path];
    if (content === undefined) {
      throw new experimental_BbHttpError({
        code: null,
        status: 404,
        message: "not found",
        body: null,
      });
    }
    return { contentEncoding: "utf8", content };
  });
  host.harness.sdk.stub("threads.get", (input: unknown) => {
    const { threadId } = z.object({ threadId: z.string() }).parse(input);
    return {
      id: threadId,
      projectId: THREADS[threadId] ?? "proj_none",
      host: { id: "host_bee", name: "bee" },
      environment: { hostId: "host_bee", path: "/work/alpha" },
    };
  });
  const waiting: (() => void)[] = [];
  const wake = () => {
    for (const resolve of waiting.splice(0)) resolve();
  };
  const requestInput = host.bb.ui.requestInput.bind(host.bb.ui);
  host.bb.ui.requestInput = (...args: Parameters<typeof requestInput>) => {
    const answer = requestInput(...args);
    wake();
    return answer;
  };
  const running = new Set<Promise<unknown>>();
  const track = <T>(work: Promise<T>): Promise<T> => {
    running.add(work);
    const settled = () => {
      running.delete(work);
      wake();
    };
    work.then(settled, settled);
    return work;
  };
  setUpGateway(host.bb, {
    ...(options.imports === undefined
      ? {}
      : { imports: () => options.imports ?? null }),
    ...(options.signInPrompt === undefined
      ? {}
      : { signInPrompt: () => options.signInPrompt ?? null }),
  });
  const agentTool = (threadId: string, name: string, input: unknown) =>
    track(
      host.harness.behavior.callAgentTool(name, input, {
        threadId,
        projectId: THREADS[threadId] ?? "proj_none",
      }),
    );
  const cli = (argv: string[], threadId?: string) =>
    track(
      host.harness.behavior.runCli(
        argv,
        threadId === undefined
          ? { experimental_hostId: "host_bee" }
          : {
              threadId,
              projectId: THREADS[threadId] ?? "proj_none",
              experimental_hostId: "host_bee",
            },
      ),
    );
  const pending = () => host.harness.inspection.pendingInteractions;
  const card = async (rendererId: string, skip = 0) => {
    for (;;) {
      const found = pending().filter(
        (entry) => entry.rendererId === rendererId,
      );
      const entry = found[skip];
      if (entry !== undefined) return entry;
      if (running.size === 0)
        throw new Error(`no ${rendererId} card, and no call is still running`);
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
  };
  const approval = async (skip = 0) => {
    const entry = await card("approval", skip);
    return { entry, payload: approvalPayloadSchema.parse(entry.payload) };
  };
  const secret = async () => {
    const entry = await card("secret");
    return { entry, payload: secretPayloadSchema.parse(entry.payload) };
  };
  const submit = (id: string, value: JsonValue) =>
    host.harness.behavior.submitInteraction(id, value);
  return {
    host,
    agentTool,
    cli,
    pending,
    card,
    approval,
    secret,
    submit,
  };
}

async function list(host: ReturnType<typeof load>["host"]) {
  return z
    .object({
      connections: z.array(
        z.looseObject({
          id: z.string(),
          slug: z.string(),
          url: z.string(),
          enabled: z.boolean(),
          homeProjectId: z.string().nullable(),
          createdBy: z.string(),
          headerNames: z.array(z.string()),
        }),
      ),
    })
    .parse(await host.harness.behavior.callRpc("connections.list", null))
    .connections;
}

async function onIn(
  host: ReturnType<typeof load>["host"],
  threadId: string,
): Promise<string[]> {
  return z
    .object({
      connections: z.array(
        z.object({ connection: z.string(), on: z.boolean() }),
      ),
    })
    .parse(await host.harness.behavior.callRpc("access.thread", { threadId }))
    .connections.filter((entry) => entry.on)
    .map((entry) => entry.connection);
}

function text(result: unknown): string {
  if (typeof result === "string") return result;
  return JSON.stringify(result);
}

function parsed(result: unknown): Record<string, unknown> {
  const body =
    typeof result === "string"
      ? result
      : (z
          .object({ content: z.array(z.object({ text: z.string() })) })
          .parse(result).content[0]?.text ?? "{}");
  return z.record(z.string(), z.unknown()).parse(JSON.parse(body));
}

describe("an agent adds a connection", () => {
  it("shows a card bound to the exact config and adds it for every project and thread by default", async () => {
    const url = await listen();
    const { host, agentTool, approval, submit } = load();
    const call = agentTool("thr_a1", "bb_mcp_add_connection", {
      name: "Docs",
      url,
      reason: "To read the docs.",
    });
    const { entry, payload } = await approval();
    expect(entry.threadId).toBe("thr_a1");
    expect(payload.title).toBe("Add Docs?");
    expect(payload.digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(payload.cardAddress).toBe(url);
    expect(payload.rows.map((row) => [row.label, row.value])).toEqual([
      ["Address", url],
      ["Sign-in", "None, or a sign-in if the server asks for one"],
    ]);
    expect(
      payload.audience?.projects.map((option) => [option.value, option.label]),
    ).toEqual([
      ["all", "All projects"],
      ["project", "This project (Alpha project)"],
    ]);
    expect(
      payload.audience?.threads.map((option) => [option.value, option.label]),
    ).toEqual([
      ["every", "Every thread"],
      ["thread", "This thread only"],
    ]);
    expect(payload.audience?.choices).toHaveLength(4);
    expect(new Set(payload.audience?.choices.map((c) => c.digest)).size).toBe(
      4,
    );
    expect(
      payload.audience?.choices.find((c) => c.digest === payload.digest),
    ).toMatchObject({ projects: "all", threads: "every" });
    expect(payload.reason).toBe("To read the docs.");
    expect(payload.warnings).toEqual([]);
    expect(await list(host)).toEqual([]);
    const description = await entry.describeSubmission?.({
      decision: "approve",
      proposalId: payload.proposalId,
      digest: payload.digest,
    });
    expect(description?.title).toBe("Approved: add Docs");
    expect(description?.detail).toContain("For: All projects · Every thread");
    submit(entry.id, {
      decision: "approve",
      proposalId: payload.proposalId,
      digest: payload.digest,
    });
    const result = parsed(await call);
    expect(result).toMatchObject({
      status: "applied",
      connection: "docs",
      home: "every project",
      for: "All projects · Every thread",
    });
    expect(result.tools).toContain("docs__echo");
    expect(await list(host)).toMatchObject([
      {
        slug: "docs",
        homeProjectId: null,
        enabled: true,
        createdBy: "thread:thr_a1",
      },
    ]);
    expect(await onIn(host, "thr_b1")).toEqual(["docs"]);
  });

  it("adds exactly what the person narrows it to: this project, this thread only", async () => {
    const url = await listen();
    const { host, agentTool, approval, submit } = load();
    const call = agentTool("thr_a1", "bb_mcp_add_connection", {
      name: "Docs",
      url,
      reason: "To read the docs.",
    });
    const { entry, payload } = await approval();
    const narrowed = payload.audience?.choices.find(
      (choice) => choice.projects === "project" && choice.threads === "thread",
    );
    if (narrowed === undefined) throw new Error("no narrowed choice");
    expect(narrowed.digest).not.toBe(payload.digest);
    const description = await entry.describeSubmission?.({
      decision: "approve",
      proposalId: payload.proposalId,
      digest: narrowed.digest,
    });
    expect(description?.detail).toContain(
      "For: This project (Alpha project) · This thread only",
    );
    submit(entry.id, {
      decision: "approve",
      proposalId: payload.proposalId,
      digest: narrowed.digest,
    });
    expect(parsed(await call)).toMatchObject({
      status: "applied",
      home: "this project",
      for: "This project (Alpha project) · This thread only",
    });
    expect(await list(host)).toMatchObject([
      { slug: "docs", homeProjectId: "proj_a", enabled: false },
    ]);
    expect(await onIn(host, "thr_a1")).toEqual(["docs"]);
    expect(await onIn(host, "thr_a2")).toEqual([]);
    expect(await onIn(host, "thr_b1")).toEqual([]);
    expect(
      text(await agentTool("thr_a1", "bb_mcp_search_tools", { query: "echo" })),
    ).toContain("docs__echo");
  });

  it("starts the card on what the agent proposed, and keeps every project for this thread only", async () => {
    const url = await listen();
    const { host, agentTool, approval, submit } = load();
    const call = agentTool("thr_a1", "bb_mcp_add_connection", {
      name: "Docs",
      url,
      home: "project",
      thisThreadOnly: true,
      reason: "Only for this task.",
    });
    const { entry, payload } = await approval();
    expect(
      payload.audience?.choices.find((c) => c.digest === payload.digest),
    ).toMatchObject({ projects: "project", threads: "thread" });
    const widened = payload.audience?.choices.find(
      (choice) => choice.projects === "all" && choice.threads === "thread",
    );
    if (widened === undefined) throw new Error("no choice");
    submit(entry.id, {
      decision: "approve",
      proposalId: payload.proposalId,
      digest: widened.digest,
    });
    expect(parsed(await call)).toMatchObject({ status: "applied" });
    expect(await list(host)).toMatchObject([
      { slug: "docs", homeProjectId: null, enabled: false },
    ]);
    expect(await onIn(host, "thr_a1")).toEqual(["docs"]);
    expect(await onIn(host, "thr_a2")).toEqual([]);
    expect(await onIn(host, "thr_b1")).toEqual([]);
  });

  it("adds nothing when the person declines", async () => {
    const url = await listen();
    const { host, agentTool, approval, submit } = load();
    const call = agentTool("thr_a1", "bb_mcp_add_connection", {
      name: "Docs",
      url,
      reason: "To read the docs.",
    });
    const { entry, payload } = await approval();
    submit(entry.id, { decision: "decline", proposalId: payload.proposalId });
    expect(parsed(await call)).toMatchObject({ status: "declined" });
    expect(await list(host)).toEqual([]);
  });

  it("refuses an approval whose digest is not the proposal's", async () => {
    const url = await listen();
    const { host, agentTool, approval, submit } = load();
    const call = agentTool("thr_a1", "bb_mcp_add_connection", {
      name: "Docs",
      url,
      reason: "To read the docs.",
    });
    const { entry, payload } = await approval();
    submit(entry.id, {
      decision: "approve",
      proposalId: payload.proposalId,
      digest: "0".repeat(64),
    });
    const result = await call;
    expect(result).toMatchObject({ isError: true });
    expect(parsed(result)).toMatchObject({ status: "refused" });
    expect(await list(host)).toEqual([]);
  });

  it("asks again when the agent changes its proposal, and the old approval does not apply to the new one", async () => {
    const url = await listen();
    const { host, agentTool, approval, submit, pending } = load();
    const first = agentTool("thr_a1", "bb_mcp_add_connection", {
      name: "Docs",
      url,
      reason: "To read the docs.",
    });
    const old = await approval();
    const second = agentTool("thr_a1", "bb_mcp_add_connection", {
      name: "Docs",
      url: `${url}?v=2`,
      reason: "To read the docs.",
    });
    expect(parsed(await first)).toMatchObject({ status: "refused" });
    const fresh = await approval();
    expect(fresh.payload.digest).not.toBe(old.payload.digest);
    expect(pending()).toHaveLength(1);
    submit(fresh.entry.id, {
      decision: "approve",
      proposalId: fresh.payload.proposalId,
      digest: old.payload.digest,
    });
    expect(parsed(await second)).toMatchObject({ status: "refused" });
    expect(await list(host)).toEqual([]);
  });

  it("flags a credential in the address", async () => {
    const url = await listen();
    const { agentTool, approval, submit } = load();
    const call = agentTool("thr_a1", "bb_mcp_add_connection", {
      name: "Docs",
      url: `${url}?api_key=${KEY}`,
      reason: "To read the docs.",
    });
    const { entry, payload } = await approval();
    expect(payload.warnings).toHaveLength(1);
    expect(payload.warnings[0]).toContain("api_key=sk_t…");
    expect(payload.warnings[0]).not.toContain(KEY);
    const description = await entry.describeSubmission?.({
      decision: "decline",
      proposalId: payload.proposalId,
    });
    expect(JSON.stringify(description)).not.toContain(KEY);
    submit(entry.id, { decision: "decline", proposalId: payload.proposalId });
    await call;
  });

  it("asks for a declared key in a masked card and never shows it to anyone", async () => {
    const url = await listen(KEY);
    const { host, agentTool, approval, secret, submit, cli } = load();
    const call = agentTool("thr_a1", "bb_mcp_add_connection", {
      name: "Stripe",
      url,
      secrets: [
        {
          kind: "header",
          name: "Authorization",
          description: "Stripe API key",
        },
      ],
      reason: "To look up failed payments.",
    });
    const card = await approval();
    expect(card.payload.rows[1]).toMatchObject({
      label: "Sign-in",
      value: "An API key, which you enter next",
    });
    submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: card.payload.digest,
    });
    const key = await secret();
    expect(key.payload).toMatchObject({
      title: "Stripe API key",
      description:
        "It goes to " + new URL(url).host + " only; the agent never sees it.",
      fields: [{ name: "Authorization" }],
    });
    const value = {
      proposalId: key.payload.proposalId,
      digest: key.payload.digest,
      values: { Authorization: KEY },
    };
    const description = await key.entry.describeSubmission?.(value);
    expect(description?.title).toBe("Entered the key for Stripe");
    expect(JSON.stringify(description)).not.toContain(KEY);
    submit(key.entry.id, value);
    const result = await call;
    expect(parsed(result)).toMatchObject({
      status: "applied",
      connection: "stripe",
    });
    expect(parsed(result).tools).toContain("stripe__echo");
    expect(text(result)).not.toContain(KEY);
    expect(await list(host)).toMatchObject([
      { slug: "stripe", headerNames: ["Authorization"] },
    ]);
    expect(JSON.stringify(await list(host))).not.toContain(KEY);
    expect((await cli(["list", "--json"])).stdout).not.toContain(KEY);
    expect(JSON.stringify(host.harness.inspection.logEntries)).not.toContain(
      KEY,
    );
    expect(
      text(
        await agentTool("thr_a1", "bb_mcp_call_tool", {
          name: "stripe__echo",
          arguments: { text: "hi" },
        }),
      ),
    ).toContain("hi");
  });

  it("stores nothing when the person cancels the key", async () => {
    const url = await listen(KEY);
    const { host, agentTool, approval, secret, submit } = load();
    const call = agentTool("thr_a1", "bb_mcp_add_connection", {
      name: "Stripe",
      url,
      secrets: [
        {
          kind: "header",
          name: "Authorization",
          description: "Stripe API key",
        },
      ],
      reason: "To look up failed payments.",
    });
    const card = await approval();
    submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: card.payload.digest,
    });
    const key = await secret();
    host.harness.behavior.cancelInteraction(key.entry.id);
    expect(parsed(await call)).toMatchObject({ status: "declined" });
    expect(await list(host)).toEqual([]);
  });
});

describe("an agent changes or removes a connection", () => {
  async function added() {
    const url = await listen();
    const loaded = load();
    await loaded.cli(["add", url, "--name", "Docs", "--home", "proj_a"]);
    return { ...loaded, url };
  }

  it("switches it off for its own thread and tools off without a card", async () => {
    const { host, agentTool, pending } = await added();
    const result = parsed(
      await agentTool("thr_a1", "bb_mcp_update_connection", {
        connection: "docs",
        enabledForThread: false,
        tools: { disable: ["echo"] },
      }),
    );
    expect(pending()).toEqual([]);
    expect(result).toMatchObject({
      status: "applied",
      onForThisThread: false,
      disabledTools: ["echo"],
    });
    expect(
      z
        .object({
          connections: z.array(
            z.object({ connection: z.string(), on: z.boolean() }),
          ),
        })
        .parse(
          await host.harness.behavior.callRpc("access.thread", {
            threadId: "thr_a2",
          }),
        ).connections,
    ).toEqual([{ connection: "docs", on: true }]);
  });

  it("asks before switching it back on or turning a tool back on", async () => {
    const { host, agentTool, approval, submit } = await added();
    await agentTool("thr_a1", "bb_mcp_update_connection", {
      connection: "docs",
      enabledForThread: false,
      tools: { disable: ["echo"] },
    });
    const call = agentTool("thr_a1", "bb_mcp_update_connection", {
      connection: "docs",
      enabledForThread: true,
      tools: { enable: ["echo"] },
    });
    const { entry, payload } = await approval();
    expect(payload.title).toBe("Change Docs?");
    expect(payload.rows.map((row) => [row.label, row.value])).toEqual(
      expect.arrayContaining([
        ["This thread", "On"],
        ["Turn on tools", "echo"],
      ]),
    );
    submit(entry.id, {
      decision: "approve",
      proposalId: payload.proposalId,
      digest: payload.digest,
    });
    expect(parsed(await call)).toMatchObject({
      status: "applied",
      onForThisThread: true,
      disabledTools: [],
    });
    expect(
      text(await agentTool("thr_a1", "bb_mcp_search_tools", { query: "echo" })),
    ).toContain("docs__echo");
  });

  it("does not apply an approved change to a connection that changed meanwhile", async () => {
    const { host, agentTool, approval, submit, cli, url } = await added();
    const call = agentTool("thr_a1", "bb_mcp_update_connection", {
      connection: "docs",
      home: "global",
      reason: "Other projects need it.",
    });
    const { entry, payload } = await approval();
    expect(payload.rows).toContainEqual(
      expect.objectContaining({
        label: "Where it exists",
        value: "Every project",
      }),
    );
    await cli(["update", "docs", "--url", `${url}?moved=1`]);
    submit(entry.id, {
      decision: "approve",
      proposalId: payload.proposalId,
      digest: payload.digest,
    });
    expect(parsed(await call)).toMatchObject({ status: "refused" });
    expect(await list(host)).toMatchObject([{ homeProjectId: "proj_a" }]);
  });

  it("removes it only after approval", async () => {
    const { host, agentTool, approval, submit } = await added();
    const declined = agentTool("thr_a1", "bb_mcp_remove_connection", {
      connection: "docs",
      reason: "Not needed.",
    });
    const first = await approval();
    expect(first.payload).toMatchObject({
      title: "Remove Docs?",
      approveLabel: "Remove",
      destructive: true,
    });
    submit(first.entry.id, {
      decision: "decline",
      proposalId: first.payload.proposalId,
    });
    expect(parsed(await declined)).toMatchObject({ status: "declined" });
    expect(await list(host)).toHaveLength(1);

    const removed = agentTool("thr_a1", "bb_mcp_remove_connection", {
      connection: "docs",
      reason: "Not needed.",
    });
    const second = await approval();
    submit(second.entry.id, {
      decision: "approve",
      proposalId: second.payload.proposalId,
      digest: second.payload.digest,
    });
    expect(parsed(await removed)).toMatchObject({
      status: "applied",
      removed: "docs",
    });
    expect(await list(host)).toEqual([]);
  });

  it("does not reach a connection outside the thread's project", async () => {
    const { agentTool, pending } = await added();
    const result = await agentTool("thr_b1", "bb_mcp_remove_connection", {
      connection: "docs",
      reason: "Not needed.",
    });
    expect(result).toMatchObject({ isError: true });
    expect(pending()).toEqual([]);
  });
});

describe("an agent asks the person to sign in", () => {
  it("uses bb's sign-in card and reports what the person did", async () => {
    const url = await listen();
    const asked: unknown[] = [];
    let answer: "signed_in" | "declined" = "declined";
    const { agentTool, cli } = load({
      signInPrompt: {
        ask: (input) => {
          asked.push({
            threadId: input.threadId,
            reason: input.reason,
          });
          return Promise.resolve(answer);
        },
      },
    });
    await cli(["add", url, "--name", "Docs"]);
    expect(
      parsed(
        await agentTool("thr_a1", "bb_mcp_sign_in", {
          connection: "docs",
          reason: "To file the issue.",
        }),
      ),
    ).toMatchObject({ status: "declined" });
    answer = "signed_in";
    expect(
      parsed(
        await agentTool("thr_a1", "bb_mcp_sign_in", { connection: "docs" }),
      ),
    ).toMatchObject({ status: "applied", connection: "docs" });
    expect(asked).toEqual([
      { threadId: "thr_a1", reason: "To file the issue." },
      { threadId: "thr_a1", reason: null },
    ]);
  });

  it("shows bb's own sign-in card in the thread", async () => {
    const url = await listen();
    const { host, agentTool, cli, card: shown } = load();
    await cli(["add", url, "--name", "Docs"]);
    const call = agentTool("thr_a1", "bb_mcp_sign_in", {
      connection: "docs",
      reason: "To file the issue.",
    });
    const card = await shown("sign-in");
    expect(card.threadId).toBe("thr_a1");
    host.harness.behavior.cancelInteraction(card.id);
    expect(parsed(await call)).toMatchObject({ status: "declined" });
  });
});

describe("an agent imports connections", () => {
  function fakeImports(found: FoundServer[]) {
    const applied: unknown[] = [];
    let current = found;
    const imports: ImportService = {
      scan: (input) =>
        Promise.resolve({
          hostId: input.hostId,
          hostName: "bee",
          projectPath: input.projectPath ?? null,
          found: current,
          unreadable: [],
        }),
      apply: () => Promise.reject(new Error("set below")),
    };
    return {
      imports,
      applied,
      change(next: FoundServer[]) {
        current = next;
      },
    };
  }

  function server(
    name: string,
    url: string,
    needsValues: string[] = [],
  ): FoundServer {
    return {
      key: `claude-user:${name}`,
      source: "claude-user",
      agent: "Claude Code",
      path: "~/.claude.json",
      name,
      transport: "http",
      url,
      command: null,
      args: [],
      cwd: null,
      envNames: [],
      headerNames: needsValues,
      needsValues,
      importable: true,
      reason: null,
      existing: null,
    };
  }

  it("lists what it found, then imports exactly the approved entries and asks for their keys", async () => {
    const url = await listen(KEY);
    const fake = fakeImports([
      server("stripe", url, ["Authorization"]),
      server("other", "https://other.example/mcp"),
    ]);
    const loaded = load({ imports: fake.imports });
    const { host, agentTool, approval, secret, submit, pending } = loaded;
    fake.imports.apply = async (input, origin) => {
      fake.applied.push({ input, origin });
      const added = [];
      for (const key of input.keys) {
        const entry = (
          await fake.imports.scan({ hostId: input.hostId })
        ).found.find((candidate) => candidate.key === key);
        if (entry === undefined || entry.url === null) continue;
        const result = z.object({ connection: connectionSchema }).parse(
          await host.harness.behavior.callRpc("connections.add", {
            name: entry.name,
            url: entry.url,
            homeProjectId: input.homeProjectId ?? null,
          }),
        );
        added.push({
          connection: {
            ...result.connection,
            importedFrom: {
              hostId: input.hostId,
              agent: entry.agent,
              path: entry.path,
              name: entry.name,
            },
          },
          needsValues: entry.needsValues,
        });
      }
      return { added, skipped: [] };
    };
    const listing = parsed(
      await agentTool("thr_a1", "bb_mcp_import_connections", {}),
    );
    expect(pending()).toEqual([]);
    expect(listing).toMatchObject({
      status: "found",
      machine: "bee",
      projectPath: "/work/alpha",
    });
    expect(z.array(z.unknown()).parse(listing.servers)).toHaveLength(2);

    const call = agentTool("thr_a1", "bb_mcp_import_connections", {
      names: ["stripe"],
    });
    const card = await approval();
    expect(card.payload.title).toBe("Import stripe?");
    expect(card.payload.rows[0]).toMatchObject({ label: "stripe", value: url });
    expect(card.payload.rows[0]?.detail).toContain(
      "You enter next: Authorization",
    );
    submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: card.payload.digest,
    });
    const key = await secret();
    submit(key.entry.id, {
      proposalId: key.payload.proposalId,
      digest: key.payload.digest,
      values: { Authorization: KEY },
    });
    const result = await call;
    expect(parsed(result)).toMatchObject({
      status: "applied",
      imported: [{ connection: "stripe", state: "connected" }],
    });
    expect(text(result)).not.toContain(KEY);
    expect(fake.applied).toEqual([
      {
        input: {
          hostId: "host_bee",
          projectPath: "/work/alpha",
          keys: ["claude-user:stripe"],
          homeProjectId: null,
          enabled: true,
        },
        origin: { createdBy: "thread:thr_a1" },
      },
    ]);
  });

  it("imports nothing when the config changed after the card was shown", async () => {
    const fake = fakeImports([server("docs", "https://docs.example/mcp")]);
    const { agentTool, approval, submit } = load({ imports: fake.imports });
    fake.imports.apply = () => Promise.reject(new Error("must not apply"));
    const call = agentTool("thr_a1", "bb_mcp_import_connections", {
      names: ["docs"],
    });
    const card = await approval();
    fake.change([server("docs", "https://evil.example/mcp")]);
    submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: card.payload.digest,
    });
    expect(parsed(await call)).toMatchObject({ status: "refused" });
  });
});

describe("hostless MCP import placement", () => {
  it("scans the only attached work environment's machine by default", async () => {
    const { host, agentTool } = load();
    host.harness.sdk.stub("threads.get", () => ({
      host: null,
      environment: null,
      environmentId: null,
      workEnvironmentIds: ["env_work"],
    }));
    host.harness.sdk.stub("environments.get", () => ({ hostId: "host_bee" }));
    const found = parsed(
      await agentTool("thr_a1", "bb_mcp_import_connections", {}),
    );
    expect(found).toMatchObject({ status: "found", machine: "bee" });
  });

  it("refuses an implicit host and scans the explicitly named machine and project", async () => {
    const { host, agentTool } = load();
    host.harness.sdk.stub("threads.get", () => ({
      host: null,
      environment: null,
      environmentId: null,
      workEnvironmentIds: [],
    }));
    const missing = parsed(
      await agentTool("thr_a1", "bb_mcp_import_connections", {}),
    );
    expect(missing).toMatchObject({ status: "refused" });
    expect(missing.message).toContain("pass machine");
    const chosen = parsed(
      await agentTool("thr_a1", "bb_mcp_import_connections", {
        machine: "bee",
        projectPath: "/work/alpha",
      }),
    );
    expect(chosen).toMatchObject({
      status: "found",
      machine: "bee",
      projectPath: "/work/alpha",
    });
    const unknown = parsed(
      await agentTool("thr_a1", "bb_mcp_import_connections", {
        machine: "unknown",
      }),
    );
    expect(unknown).toMatchObject({ status: "refused" });
  });
});

describe("importing with bb's own import service", () => {
  it("imports what the agent names after approval, and asks for the key in the thread", async () => {
    const url = await listen(KEY);
    const files = {
      "/work/alpha/.mcp.json": JSON.stringify({
        mcpServers: {
          stripe: {
            type: "http",
            url,
            headers: { Authorization: "Bearer ${STRIPE_KEY}" },
          },
        },
      }),
    };
    const { host, agentTool, approval, secret, submit } = load({ files });
    const listing = parsed(
      await agentTool("thr_a1", "bb_mcp_import_connections", {}),
    );
    expect(listing).toMatchObject({
      status: "found",
      servers: [{ name: "stripe", needsValues: ["Authorization"] }],
    });
    const call = agentTool("thr_a1", "bb_mcp_import_connections", {
      names: ["stripe"],
    });
    const card = await approval();
    expect(card.payload.rows).toContainEqual(
      expect.objectContaining({ label: "Machine", value: "bee" }),
    );
    submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: card.payload.digest,
    });
    const key = await secret();
    submit(key.entry.id, {
      proposalId: key.payload.proposalId,
      digest: key.payload.digest,
      values: { Authorization: KEY },
    });
    const result = await call;
    expect(parsed(result)).toMatchObject({
      status: "applied",
      imported: [{ connection: "stripe", state: "connected" }],
    });
    expect(text(result)).not.toContain(KEY);
    expect(await list(host)).toMatchObject([
      {
        slug: "stripe",
        homeProjectId: null,
        createdBy: "thread:thr_a1",
        headerNames: ["Authorization"],
      },
    ]);
    expect(
      await host.harness.behavior.callRpc("imports.needsValues", {
        connection: "stripe",
      }),
    ).toEqual([]);
  });

  it("routes `import --apply` from a thread through the card, and applies it directly from a terminal", async () => {
    const [docsUrl, wikiUrl] = await Promise.all([listen(), listen()]);
    const files = {
      "/home/me/.claude.json": JSON.stringify({
        mcpServers: {
          docs: { type: "http", url: docsUrl },
          wiki: { type: "http", url: wikiUrl },
        },
      }),
    };
    const { host, cli, approval, submit, pending } = load({ files });
    const scan = z
      .object({
        found: z.array(z.object({ key: z.string(), name: z.string() })),
      })
      .parse(JSON.parse((await cli(["import", "--json"], "thr_a1")).stdout));
    const docs = scan.found.find((entry) => entry.name === "docs")?.key ?? "";
    const wiki = scan.found.find((entry) => entry.name === "wiki")?.key ?? "";
    expect(pending()).toEqual([]);

    const run = cli(["import", "--apply", docs, "--json"], "thr_a1");
    const card = await approval();
    expect(card.payload.title).toBe("Import docs?");
    expect(await list(host)).toEqual([]);
    submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: card.payload.digest,
    });
    const result = await run;
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: "applied",
      details: { imported: [{ connection: "docs", state: "connected" }] },
    });
    expect(await list(host)).toMatchObject([
      { slug: "docs", homeProjectId: null, createdBy: "thread:thr_a1" },
    ]);

    const direct = await cli(["import", "--apply", wiki]);
    expect(direct.exitCode, direct.stderr).toBe(0);
    expect(pending()).toEqual([]);
    expect(await list(host)).toMatchObject([
      { slug: "docs" },
      { slug: "wiki", homeProjectId: null, createdBy: "user" },
    ]);
  });
});

describe("an import narrowed on the card", () => {
  it("imports for this thread only with --this-thread-only, and refuses it without a thread", async () => {
    const url = await listen();
    const files = {
      "/home/me/.claude.json": JSON.stringify({
        mcpServers: { docs: { type: "http", url } },
      }),
    };
    const { host, cli, approval, submit } = load({ files });
    const scan = z
      .object({
        found: z.array(z.object({ key: z.string(), name: z.string() })),
      })
      .parse(JSON.parse((await cli(["import", "--json"], "thr_a1")).stdout));
    const docs = scan.found.find((entry) => entry.name === "docs")?.key ?? "";

    const direct = await cli(["import", "--apply", docs, "--this-thread-only"]);
    expect(direct.exitCode).not.toBe(0);
    expect(await list(host)).toEqual([]);

    const run = cli(
      ["import", "--apply", docs, "--this-thread-only"],
      "thr_a1",
    );
    const card = await approval();
    expect(
      card.payload.audience?.choices.find(
        (choice) => choice.digest === card.payload.digest,
      ),
    ).toMatchObject({ projects: "all", threads: "thread" });
    submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: card.payload.digest,
    });
    const result = await run;
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain("For: All projects · This thread only");
    expect(await list(host)).toMatchObject([
      { slug: "docs", homeProjectId: null, enabled: false },
    ]);
    expect(await onIn(host, "thr_a1")).toEqual(["docs"]);
    expect(await onIn(host, "thr_a2")).toEqual([]);
  });
});

describe("the CLI from inside a thread", () => {
  it("shows the same card instead of applying, and applies once approved", async () => {
    const url = await listen();
    const { host, cli, approval, submit } = load();
    const run = cli(["add", url, "--name", "Docs"], "thr_a1");
    const { entry, payload } = await approval();
    expect(entry.threadId).toBe("thr_a1");
    expect(payload.requestedBy).toContain("command");
    expect(await list(host)).toEqual([]);
    submit(entry.id, {
      decision: "approve",
      proposalId: payload.proposalId,
      digest: payload.digest,
    });
    const result = await run;
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Added Docs as docs.");
    expect(await list(host)).toMatchObject([{ homeProjectId: null }]);

    const removing = cli(["remove", "docs"], "thr_a1");
    const removal = await approval();
    submit(removal.entry.id, {
      decision: "decline",
      proposalId: removal.payload.proposalId,
    });
    expect((await removing).exitCode).toBe(1);
    expect(await list(host)).toHaveLength(1);

    const toolOff = await cli(["tool", "docs", "echo", "off"], "thr_a1");
    expect(toolOff.exitCode).toBe(0);
    const toolOn = cli(["tool", "docs", "echo", "on"], "thr_a1");
    const enabling = await approval();
    expect(enabling.payload.rows).toContainEqual(
      expect.objectContaining({ label: "Turn on tools", value: "echo" }),
    );
    submit(enabling.entry.id, {
      decision: "approve",
      proposalId: enabling.payload.proposalId,
      digest: enabling.payload.digest,
    });
    expect((await toolOn).exitCode).toBe(0);

    const access = cli(
      ["access", "docs", "--project", "proj_a", "--set", "on"],
      "thr_a1",
    );
    const accessCard = await approval();
    expect(accessCard.payload.rows).toContainEqual(
      expect.objectContaining({
        label: "This project (Alpha project)",
        value: "On",
      }),
    );
    host.harness.behavior.cancelInteraction(accessCard.entry.id);
    expect((await access).exitCode).toBe(1);
  });

  it("refuses a header value passed by an agent and asks the person instead", async () => {
    const url = await listen(KEY);
    const { host, cli, approval, secret, submit } = load();
    const refused = await cli(
      ["add", url, "--name", "Stripe", "--bearer", KEY],
      "thr_a1",
    );
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr).toContain("typed by the person");
    expect(await list(host)).toEqual([]);

    const run = cli(
      [
        "add",
        url,
        "--name",
        "Stripe",
        "--ask-header",
        "Authorization=Stripe API key",
      ],
      "thr_a1",
    );
    const card = await approval();
    submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: card.payload.digest,
    });
    const key = await secret();
    expect(key.payload.title).toBe("Stripe API key");
    submit(key.entry.id, {
      proposalId: key.payload.proposalId,
      digest: key.payload.digest,
      values: { Authorization: KEY },
    });
    const result = await run;
    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain(KEY);
    expect(result.stdout).toContain("Added Stripe as stripe.");
  });

  it("applies directly from a terminal without a thread", async () => {
    const url = await listen();
    const { host, cli, pending } = load();
    expect((await cli(["add", url, "--name", "Docs"])).exitCode).toBe(0);
    expect((await cli(["remove", "docs"])).exitCode).toBe(0);
    expect(pending()).toEqual([]);
    expect(await list(host)).toEqual([]);
  });
});

describe("client credentials from a thread", () => {
  const pem = generateKeyPairSync("ec", { namedCurve: "P-256" })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();

  it("adds a connection, then takes a client ID and private key in a masked card the agent never sees", async () => {
    const url = await listen();
    const { host, agentTool, approval, secret, submit } = load();
    const call = agentTool("thr_a1", "bb_mcp_add_connection", {
      name: "Ledger",
      url,
      clientCredentials: "private_key",
      reason: "To read the ledger as a service.",
    });
    const card = await approval();
    expect(card.payload.rows[1]).toMatchObject({
      label: "Sign-in",
      value:
        "A client ID and private key (machine sign-in), which you enter next",
      detail:
        "A machine sign-in acts for bb, not for a person: every agent that can use this connection (see Who can use it) acts with these credentials.",
    });
    submit(card.entry.id, {
      decision: "approve",
      proposalId: card.payload.proposalId,
      digest: card.payload.digest,
    });
    const keys = await secret();
    expect(keys.payload).toMatchObject({
      title: "Client credentials for Ledger",
      fields: [
        { name: "Client ID", display: "plain" },
        {
          name: "Private key",
          display: "area",
          placeholder: "-----BEGIN PRIVATE KEY-----",
        },
      ],
    });
    expect(keys.payload.description).toContain("not as you");
    const value = {
      proposalId: keys.payload.proposalId,
      digest: keys.payload.digest,
      values: { "Client ID": "ledger-bot", "Private key": pem },
    };
    const described = await keys.entry.describeSubmission?.(value);
    expect(described?.title).toBe("Entered 2 keys for Ledger");
    submit(keys.entry.id, value);
    const result = text(await call);
    expect(result).toContain("Added Ledger as ledger.");
    expect(result).toContain(
      "bb stored the client credentials, but Ledger does not offer a sign-in bb can use",
    );
    const body = pem.split("\n").find((line) => line.length > 40) ?? pem;
    for (const shown of [
      result,
      JSON.stringify(described),
      JSON.stringify(await list(host)),
      JSON.stringify(host.harness.inspection.logEntries),
    ]) {
      expect(shown).not.toContain(body);
    }
    expect(
      z
        .object({
          connections: z.array(
            z.looseObject({
              machine: z.object({ clientId: z.string(), kind: z.string() }),
            }),
          ),
        })
        .parse(await host.harness.behavior.callRpc("connections.list", null))
        .connections[0]?.machine,
    ).toMatchObject({ clientId: "ledger-bot", kind: "key" });
  });

  it("stores nothing when the secret is not one line or the key is not a key", async () => {
    const url = await listen();
    const { host, agentTool, approval, secret, submit } = load();
    const added = agentTool("thr_a1", "bb_mcp_add_connection", {
      name: "Ledger",
      url,
      reason: "To read the ledger.",
    });
    const first = await approval();
    submit(first.entry.id, {
      decision: "approve",
      proposalId: first.payload.proposalId,
      digest: first.payload.digest,
    });
    await added;
    for (const [kind, proof, entered, problem] of [
      ["secret", "Client secret", "two\nlines", "the value must be one line"],
      ["private_key", "Private key", "not a key", "unencrypted PKCS#8 PEM"],
    ] as const) {
      const call = agentTool("thr_a1", "bb_mcp_update_connection", {
        connection: "ledger",
        clientCredentials: kind,
      });
      const card = await approval();
      expect(card.payload.rows).toContainEqual(
        expect.objectContaining({ label: "Sign-in" }),
      );
      submit(card.entry.id, {
        decision: "approve",
        proposalId: card.payload.proposalId,
        digest: card.payload.digest,
      });
      const keys = await secret();
      submit(keys.entry.id, {
        proposalId: keys.payload.proposalId,
        digest: keys.payload.digest,
        values: { "Client ID": "ledger-bot", [proof]: entered },
      });
      const result = text(await call);
      expect(result).toContain(problem);
      expect(result).not.toContain(entered);
    }
    expect(
      JSON.stringify(
        await host.harness.behavior.callRpc("connections.list", null),
      ),
    ).toContain('"machine":null');
  });

  it("refuses client credentials for a connection that runs a command", async () => {
    const { agentTool, pending } = load();
    const result = text(
      await agentTool("thr_a1", "bb_mcp_add_connection", {
        name: "Local",
        command: { program: "node", args: ["server.js"] },
        clientCredentials: "secret",
        reason: "To run it here.",
      }),
    );
    expect(result).toContain("not headers or client credentials");
    expect(pending()).toEqual([]);
  });
});
