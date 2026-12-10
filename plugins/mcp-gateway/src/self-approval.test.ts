import { serve } from "@hono/node-server";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import type {
  ExperimentalPluginActor,
  JsonValue,
  PluginCliContext,
} from "@get-bb/plugin-sdk";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { approvalPayloadSchema } from "./cards.js";
import { EXPERIMENT_KEY, setUpGateway } from "./server.js";
import { createFakeServer } from "./testing/fake-server.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const OWN: ExperimentalPluginActor = {
  kind: "agent",
  threadId: "thr_a1",
  verified: true,
};
const OTHER: ExperimentalPluginActor = {
  kind: "agent",
  threadId: "thr_a2",
  verified: true,
};
const UNVERIFIED: ExperimentalPluginActor = {
  kind: "agent",
  threadId: "thr_a1",
  verified: false,
};
const PLUGIN: ExperimentalPluginActor = {
  kind: "plugin",
  pluginId: "bb--harness",
};
const PERSON: ExperimentalPluginActor = { kind: "person", via: "app" };
const AGENTS = [
  ["the proposing thread's agent", OWN],
  ["another thread's agent", OTHER],
  ["a command in the thread without its token", UNVERIFIED],
  ["a plugin through bb.sdk", PLUGIN],
] as const;

async function listen(): Promise<string> {
  const fake = createFakeServer({ mode: "modern" });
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

function load(options: { coreIgnoresPersonOnly?: boolean } = {}) {
  const host = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    loopbackBaseUrl: "http://127.0.0.1:4000",
    experiments: [EXPERIMENT_KEY],
  });
  cleanups.push(() => host.harness.lifecycle.dispose());
  host.harness.sdk.stub("projects.list", () => [
    { id: "proj_a", name: "Alpha project" },
  ]);
  host.harness.sdk.stub("threads.get", (input: unknown) => {
    const { threadId } = z.object({ threadId: z.string() }).parse(input);
    return {
      id: threadId,
      projectId: "proj_a",
      host: { id: "host_bee", name: "bee" },
      environment: { hostId: "host_bee", path: "/work/alpha" },
    };
  });
  if (options.coreIgnoresPersonOnly === true) {
    const requestInput = host.bb.ui.requestInput.bind(host.bb.ui);
    host.bb.ui.requestInput = (request, requestOptions) => {
      const { experimental_personOnly: _ignored, ...rest } = request;
      return requestInput(rest, requestOptions);
    };
  }
  setUpGateway(host.bb, {});
  const pending = () => host.harness.inspection.pendingInteractions;
  const card = async (rendererId: string) => {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const entry = pending().find((found) => found.rendererId === rendererId);
      if (entry !== undefined) return entry;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`no ${rendererId} card`);
  };
  const approval = async () => {
    const entry = await card("approval");
    return { entry, payload: approvalPayloadSchema.parse(entry.payload) };
  };
  const submit = (
    id: string,
    value: JsonValue,
    answeredBy: ExperimentalPluginActor = PERSON,
  ) =>
    host.harness.behavior.submitInteraction(id, value, {
      experimental_answeredBy: answeredBy,
    });
  const cli = (argv: string[], context: PluginCliContext = {}) =>
    host.harness.behavior.runCli(argv, context);
  const rpc = (
    method: string,
    input: unknown,
    actor: ExperimentalPluginActor = PERSON,
  ) =>
    host.harness.behavior.callRpc(method, input, {
      experimental_actor: actor,
    });
  const slugs = async () =>
    z
      .object({ connections: z.array(z.object({ slug: z.string() })) })
      .parse(await rpc("connections.list", null))
      .connections.map((connection) => connection.slug);
  return { host, pending, card, approval, submit, cli, rpc, slugs };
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

describe("an agent cannot answer its own cards", () => {
  it.each(AGENTS)(
    "keeps an add card open when %s answers it (bb thread interactions respond)",
    async (_name, actor) => {
      const url = await listen();
      const { host, approval, submit, slugs } = load();
      const call = host.harness.behavior.callAgentTool(
        "bb_mcp_add_connection",
        { name: "Docs", url, reason: "To read the docs." },
        { threadId: "thr_a1", projectId: "proj_a" },
      );
      const { entry, payload } = await approval();
      expect(entry.experimental_personOnly).toBe(true);
      const answer = {
        decision: "approve",
        proposalId: payload.proposalId,
        digest: payload.digest,
      };
      expect(() => submit(entry.id, answer, actor)).toThrow(
        "interaction_needs_person",
      );
      expect(await slugs()).toEqual([]);
      submit(entry.id, answer);
      expect(parsed(await call)).toMatchObject({
        status: "applied",
        connection: "docs",
      });
    },
  );

  it.each(AGENTS)(
    "applies nothing when %s answers a card that bb let through",
    async (_name, actor) => {
      const url = await listen();
      const { host, approval, submit, slugs } = load({
        coreIgnoresPersonOnly: true,
      });
      const call = host.harness.behavior.callAgentTool(
        "bb_mcp_add_connection",
        { name: "Docs", url, reason: "To read the docs." },
        { threadId: "thr_a1", projectId: "proj_a" },
      );
      const { entry, payload } = await approval();
      submit(
        entry.id,
        {
          decision: "approve",
          proposalId: payload.proposalId,
          digest: payload.digest,
        },
        actor,
      );
      const result = parsed(await call);
      expect(result).toMatchObject({ status: "refused" });
      expect(String(result.message)).toContain("not the person");
      expect(await slugs()).toEqual([]);
    },
  );

  it("does not take a key or a sign-in from an agent", async () => {
    const url = await listen();
    const { cli, card, submit, host } = load({ coreIgnoresPersonOnly: true });
    await cli(["add", url, "--name", "Docs"]);
    const call = host.harness.behavior.callAgentTool(
      "bb_mcp_sign_in",
      { connection: "docs" },
      { threadId: "thr_a1", projectId: "proj_a" },
    );
    const signIn = await card("sign-in");
    submit(signIn.id, { signedIn: true }, OWN);
    expect(parsed(await call)).toMatchObject({ status: "declined" });
  });
});

describe("an agent cannot skip a card through plugin rpc", () => {
  const changes = (url: string) =>
    [
      ["connections.add", { name: "Docs", url }],
      ["connections.update", { connection: "docs", update: { enabled: true } }],
      [
        "connections.setHeaderValues",
        { connection: "docs", values: { "X-Api-Key": "k" } },
      ],
      ["connections.remove", { connection: "docs" }],
      ["tools.setEnabled", { connection: "docs", tool: "echo", enabled: true }],
      [
        "access.setProject",
        { projectId: "proj_a", connection: "docs", override: "on" },
      ],
      [
        "access.setThread",
        { threadId: "thr_a1", connection: "docs", override: "on" },
      ],
      ["imports.apply", { hostId: "host_bee", keys: ["x"] }],
      ["connections.signIn", { connection: "docs" }],
      [
        "connections.finishSignIn",
        { callbackUrl: "http://127.0.0.1:4000/cb?state=s&code=c" },
      ],
      ["connections.signOut", { connection: "docs" }],
    ] as const;

  it.each(AGENTS)("refuses every change from %s", async (_name, actor) => {
    const url = await listen();
    const { rpc, slugs } = load();
    for (const [method, input] of changes(url)) {
      await expect(rpc(method, input, actor), method).rejects.toMatchObject({
        code: "forbidden",
        message: expect.stringContaining("Only the person can"),
      });
    }
    expect(await slugs()).toEqual([]);
  });

  it("still lets an agent read, and the person change", async () => {
    const url = await listen();
    const { rpc, slugs } = load();
    await expect(rpc("connections.list", null, OWN)).resolves.toBeTruthy();
    await expect(
      rpc("access.thread", { threadId: "thr_a1" }, OWN),
    ).resolves.toBeTruthy();
    await rpc("connections.add", { name: "Docs", url }, PERSON);
    expect(await slugs()).toEqual(["docs"]);
  });
});

describe("the CLI goes by who ran it, not the thread id it was sent", () => {
  it("shows a card in the agent's thread even when BB_THREAD_ID was left out", async () => {
    const url = await listen();
    const { cli, approval, slugs, host } = load();
    const run = cli(["add", url, "--name", "Docs"], {
      experimental_actor: OWN,
    });
    const { entry } = await approval();
    expect(entry.threadId).toBe("thr_a1");
    expect(entry.experimental_personOnly).toBe(true);
    expect(await slugs()).toEqual([]);
    host.harness.behavior.cancelInteraction(entry.id);
    expect((await run).exitCode).not.toBe(0);
    expect(await slugs()).toEqual([]);
  });

  it("refuses a change from a plugin, which has no thread to ask in", async () => {
    const url = await listen();
    const { cli, slugs } = load();
    const result = await cli(["add", url, "--name", "Docs"], {
      experimental_actor: PLUGIN,
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout + result.stderr).toContain("Only the person can");
    expect(await slugs()).toEqual([]);
  });

  it("refuses a token for another thread and finish-sign-in from an agent", async () => {
    const { cli } = load();
    const token = await cli(["token", "--thread", "thr_a2"], {
      threadId: "thr_a1",
      experimental_actor: OWN,
    });
    expect(token.exitCode).not.toBe(0);
    expect(token.stdout + token.stderr).toContain("another thread");
    const own = await cli(["token", "--json"], {
      threadId: "thr_a1",
      experimental_actor: OWN,
    });
    expect(JSON.parse(own.stdout)).toMatchObject({ threadId: "thr_a1" });
    const finish = await cli(
      ["finish-sign-in", "http://127.0.0.1:4000/cb?state=s&code=c"],
      { experimental_actor: OWN },
    );
    expect(finish.exitCode).not.toBe(0);
    expect(finish.stdout + finish.stderr).toContain("Only the person can");
  });

  it("routes sign-in from a thread through the sign-in card", async () => {
    const url = await listen();
    const { cli, card, host } = load();
    await cli(["add", url, "--name", "Docs"]);
    const run = cli(["sign-in", "docs"], {
      threadId: "thr_a1",
      experimental_actor: OWN,
    });
    const signIn = await card("sign-in");
    expect(signIn.threadId).toBe("thr_a1");
    host.harness.behavior.cancelInteraction(signIn.id);
    const result = await run;
    expect(result.exitCode).not.toBe(0);
  });
});
