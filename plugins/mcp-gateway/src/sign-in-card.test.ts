import { testFactory } from "@get-bb/plugin-sdk/next";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk/testing";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import entry, { EXPERIMENT_KEY } from "./server.js";
const plugin = testFactory(entry);
import { createSignInPrompt } from "./sign-in-card.js";
import type { PluginInteractionResult } from "@get-bb/plugin-sdk";
import {
  createFakeAuthServer,
  protectServer,
} from "./testing/fake-auth-server.js";
import { createFakeServer } from "./testing/fake-server.js";
import { firstText } from "./testing/harness.js";
import { listen } from "./testing/listen.js";
import { TOKEN_HEADER } from "./tokens.js";

const BB = "http://127.0.0.1:4000";
const CALLBACK = `${BB}/api/v1/plugins/bb--mcp-gateway/http/oauth/callback`;
const THREAD = "thr_signin";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const startSchema = z.object({
  status: z.literal("open"),
  authorizationUrl: z.string(),
});

async function world() {
  const [mcpSocket, authSocket] = await Promise.all([listen(), listen()]);
  const fake = createFakeServer({ mode: "modern", name: "notes" });
  const url = `${mcpSocket.origin}/mcp`;
  const auth = createFakeAuthServer({
    issuer: authSocket.origin,
    resource: url,
  });
  mcpSocket.handle(protectServer({ url, fetch: fake.fetch }, auth).fetch);
  authSocket.handle(auth.fetch);
  const host = createFakePluginHost({
    pluginId: "bb--mcp-gateway",
    loopbackBaseUrl: BB,
    experiments: [EXPERIMENT_KEY],
  });
  cleanups.push(async () => {
    await host.harness.lifecycle.dispose();
    await fake.close();
    await mcpSocket.close();
    await authSocket.close();
  });
  host.harness.sdk.stub("projects.list", () => []);
  await plugin(host.bb);
  await host.harness.behavior.runCli(["add", url, "--name", "Notes"]);

  const cards = () =>
    host.harness.inspection.pendingInteractions.filter(
      (interaction) => interaction.rendererId === "sign-in",
    );
  const signIn = async (): Promise<void> => {
    const started = startSchema.parse(
      await host.harness.behavior.callRpc("connections.signIn", {
        connection: "notes",
      }),
    );
    const approved = await fetch(started.authorizationUrl, {
      redirect: "manual",
    });
    const location = approved.headers.get("location") ?? "";
    if (!location.startsWith(`${CALLBACK}?`))
      throw new Error(`the browser was sent to "${location}"`);
    const finished = await host.harness.behavior.fetchHttp(
      "GET",
      `/oauth/callback?${new URL(location).search.slice(1)}`,
    );
    expect(finished.status).toBe(200);
  };
  const callFromThread = (text: string) =>
    host.harness.behavior.callAgentTool(
      "bb_mcp_call_tool",
      { name: "notes__echo", arguments: { text } },
      { threadId: THREAD, projectId: "proj_1" },
    );
  return { host, cards, signIn, callFromThread };
}

describe("the sign-in card in the thread", () => {
  it("shows one card in the calling thread and retries every waiting call after the sign-in", async () => {
    const made = await world();
    const first = made.callFromThread("one");
    const second = made.callFromThread("two");
    await expect.poll(() => made.cards().length).toBe(1);
    const [card] = made.cards();
    expect(card).toMatchObject({
      threadId: THREAD,
      title: "Sign in to Notes",
      payload: {
        name: "Notes",
        need: "sign_in",
        reason: "An agent in this thread wants to use notes__echo.",
      },
    });

    await made.signIn();
    made.host.harness.behavior.submitInteraction(card?.id ?? "", {
      signedIn: true,
    });
    expect(await first).toEqual({
      content: [{ type: "text", text: "echo(modern): one" }],
    });
    expect(await second).toEqual({
      content: [{ type: "text", text: "echo(modern): two" }],
    });
    expect(made.cards()).toEqual([]);
  });

  it("closes the card and answers the waiting calls when the person signs in somewhere else, with nobody looking at the thread", async () => {
    const made = await world();
    const first = made.callFromThread("one");
    const second = made.callFromThread("two");
    await expect.poll(() => made.cards().length).toBe(1);

    await made.signIn();
    expect(await first).toEqual({
      content: [{ type: "text", text: "echo(modern): one" }],
    });
    expect(await second).toEqual({
      content: [{ type: "text", text: "echo(modern): two" }],
    });
    expect(made.cards()).toHaveLength(1);
    made.host.harness.behavior.submitInteraction(made.cards()[0]?.id ?? "", {
      signedIn: true,
    });
    expect(made.cards()).toEqual([]);

    const again = await made.callFromThread("three");
    expect(again).toEqual({
      content: [{ type: "text", text: "echo(modern): three" }],
    });
    expect(made.cards()).toEqual([]);
  });

  it("keeps waiting for another connection's sign-in, answers on its own, and closes the card after a grace period", async () => {
    const signedIn = new Set<string>();
    const listeners = new Set<(id: string) => void>();
    const requests: { signal: AbortSignal | undefined }[] = [];
    let answer: (value: {
      outcome: "cancelled";
      reason: "user";
    }) => void = () => undefined;
    const prompt = createSignInPrompt({
      ui: {
        requestInput: (_request, options) => {
          requests.push({ signal: options?.signal });
          return new Promise((resolve) => {
            answer = resolve;
            options?.signal?.addEventListener("abort", () =>
              resolve({ outcome: "cancelled", reason: "request-aborted" }),
            );
          });
        },
      },
      connection: (id) => ({ id, name: "Notes", url: "https://n.example" }),
      isSignedIn: (id) => signedIn.has(id),
      organization: () => null,
      onSignedIn: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      timeoutMs: 1000,
      closeAfterMs: 20,
    });
    const asked = prompt.ask({
      threadId: "thr_1",
      connectionId: "mcpc_notes",
      reason: null,
    });
    await expect.poll(() => requests.length).toBe(1);
    signedIn.add("mcpc_other");
    for (const listener of listeners) listener("mcpc_other");
    for (const listener of listeners) listener("mcpc_notes");
    expect(requests[0]?.signal?.aborted).toBe(false);
    signedIn.add("mcpc_notes");
    for (const listener of listeners) listener("mcpc_notes");
    expect(await asked).toBe("signed_in");
    expect(requests[0]?.signal?.aborted).toBe(false);
    await expect.poll(() => requests[0]?.signal?.aborted).toBe(true);
    expect(listeners.size).toBe(0);

    const declined = prompt.ask({
      threadId: "thr_1",
      connectionId: "mcpc_third",
      reason: null,
    });
    await expect.poll(() => requests.length).toBe(2);
    answer({ outcome: "cancelled", reason: "user" });
    expect(await declined).toBe("declined");
    expect(listeners.size).toBe(0);
  });

  it("ends the call with a clear error when the person says not now, or answers without signing in", async () => {
    const made = await world();
    const dismissed = made.callFromThread("x");
    await expect.poll(() => made.cards().length).toBe(1);
    made.host.harness.behavior.cancelInteraction(made.cards()[0]?.id ?? "");
    const refused = await dismissed;
    expect(refused).toMatchObject({ isError: true });
    expect(JSON.stringify(refused)).toContain("did not finish signing in");

    const forged = made.callFromThread("y");
    await expect.poll(() => made.cards().length).toBe(1);
    made.host.harness.behavior.submitInteraction(made.cards()[0]?.id ?? "", {
      signedIn: true,
    });
    expect(await forged).toMatchObject({ isError: true });
  });

  it("asks through an agent's own MCP client too, holding the call open until the sign-in", async () => {
    const made = await world();
    const servers =
      await made.host.harness.behavior.experimental_resolveMcpServers(
        makePluginAgentConfigurationContext({
          thread: { id: THREAD },
          project: { id: "proj_1" },
          provider: { id: "claude-code" },
        }),
      );
    const token = servers[0]?.headers[TOKEN_HEADER] ?? "";
    const client = new Client({ name: "harness", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://gateway.test/mcp"), {
        fetch: async (resource, init) => {
          const request = new Request(resource, init);
          const headers = new Headers(request.headers);
          headers.set(TOKEN_HEADER, token);
          return made.host.harness.behavior.fetchHttp(request.method, "/mcp", {
            experimental_caller: { kind: "machine", hostId: "host-test" },
            headers: Object.fromEntries(headers.entries()),
            ...(request.body === null ? {} : { body: await request.text() }),
          });
        },
      }),
    );
    cleanups.push(() => client.close());
    const call = client.callTool({
      name: "notes__echo",
      arguments: { text: "native" },
    });
    await expect.poll(() => made.cards().length).toBe(1);
    await made.signIn();
    made.host.harness.behavior.submitInteraction(made.cards()[0]?.id ?? "", {
      signedIn: true,
    });
    expect(firstText(await call)).toBe("echo(modern): native");
  });

  it("shows no card to a caller outside a thread", async () => {
    const made = await world();
    const result = await made.host.harness.behavior.runCli([
      "call",
      "notes__echo",
    ]);
    expect(result.stdout).toBe(
      "Notes needs you to sign in: Settings → MCP connections",
    );
    expect(made.cards()).toEqual([]);
  });
});

describe("createSignInPrompt", () => {
  it("answers at once when the connection is already signed in, and leaves a caller that gives up", async () => {
    let signedIn = false;
    const requests: unknown[] = [];
    let answer: (value: {
      outcome: "cancelled";
      reason: "user";
    }) => void = () => undefined;
    const prompt = createSignInPrompt({
      ui: {
        requestInput: (request) => {
          requests.push(request);
          return new Promise((resolve) => {
            answer = resolve;
          });
        },
      },
      connection: (id) => ({
        id,
        name: "Notes",
        url: "https://notes.test/mcp",
      }),
      isSignedIn: () => signedIn,
      organization: () => null,
      timeoutMs: 1_000,
    });
    const controller = new AbortController();
    const waiting = prompt.ask({
      threadId: "t",
      connectionId: "c",
      reason: null,
      signal: controller.signal,
    });
    controller.abort(new Error("gone"));
    await expect(waiting).rejects.toThrow("gone");
    expect(requests).toHaveLength(1);
    answer({ outcome: "cancelled", reason: "user" });
    signedIn = true;
    expect(
      await prompt.ask({ threadId: "t", connectionId: "c", reason: null }),
    ).toBe("signed_in");
    expect(requests).toHaveLength(1);
  });

  it("shows one organization card per thread however many connections need it, and answers once the organization is signed in", async () => {
    let ready = false;
    const requests: { threadId: string; title: string; payload: unknown }[] =
      [];
    const answers: ((value: PluginInteractionResult) => void)[] = [];
    const prompt = createSignInPrompt({
      ui: {
        requestInput: (request) => {
          requests.push({
            threadId: request.threadId,
            title: request.title,
            payload: request.payload,
          });
          return new Promise((resolve) => {
            answers.push(resolve);
          });
        },
      },
      connection: (id) => ({ id, name: id, url: `https://${id}.test/mcp` }),
      isSignedIn: () => false,
      organization: () => ({ label: "acme.okta.com", covers: 2, ready }),
      timeoutMs: 1_000,
    });
    const asks = [
      prompt.ask({
        threadId: "t1",
        connectionId: "Notes",
        reason: null,
        need: "organization",
      }),
      prompt.ask({
        threadId: "t1",
        connectionId: "Docs",
        reason: null,
        need: "organization",
      }),
      prompt.ask({
        threadId: "t2",
        connectionId: "Docs",
        reason: null,
        need: "organization",
      }),
    ];
    await expect.poll(() => requests.length).toBe(2);
    expect(requests.map((request) => request.threadId)).toEqual(["t1", "t2"]);
    expect(requests[0]).toMatchObject({
      title: "Sign in to your organization (acme.okta.com)",
      payload: {
        need: "organization",
        organization: { label: "acme.okta.com", covers: 2 },
      },
    });
    ready = true;
    for (const answer of answers)
      answer({ outcome: "submitted", value: { signedIn: true } });
    expect(await Promise.all(asks)).toEqual([
      "signed_in",
      "signed_in",
      "signed_in",
    ]);
    expect(
      await prompt.ask({
        threadId: "t3",
        connectionId: "Notes",
        reason: null,
        need: "organization",
      }),
    ).toBe("signed_in");
    expect(requests).toHaveLength(2);
  });
});
