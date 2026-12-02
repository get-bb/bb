import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ThreadSummary } from "@do-code/protocol";
import type { McpClient } from "../mcp/contract.ts";
import { type Bb, deployment } from "./helpers.ts";

const ORIGIN = "http://docode.test";
const REDIRECT = "http://127.0.0.1:33418/callback";

type Tokens = { access_token: string; refresh_token: string; expires_in: number; scope: string };

const base64Url = (bytes: Buffer) => bytes.toString("base64url");

describe("mcp: an MCP server with OAuth sign-in", () => {
  let bb: Bb;
  let clientId: string;

  /** A request with no session: what an agent sends. */
  const raw = (method: string, path: string, init: RequestInit = {}) =>
    bb.fetch(new Request(`${ORIGIN}${path}`, { method, ...init }));

  const form = (path: string, fields: Record<string, string>) =>
    raw("POST", path, {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    });

  /** Sign in as an agent would, with the person approving `access`, and return its tokens. */
  async function signIn(access: string, user = "sawyer", workspaceId?: string): Promise<Tokens> {
    const verifier = base64Url(randomBytes(32));
    const challenge = base64Url(createHash("sha256").update(verifier).digest());
    const authorization = {
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "st4te",
      resource: `${ORIGIN}/mcp`,
    };
    const details = await bb.api<{ csrfToken: string; workspaces: { id: string }[] }>(
      user,
      "POST",
      "/oauth/mcp/approval",
      authorization,
    );
    const decided = await bb.api<{ redirectTo: string }>(user, "POST", "/oauth/mcp/decision", {
      authorization,
      decision: {
        _tag: "browser-session",
        access,
        csrfToken: details.csrfToken,
        ...(workspaceId === undefined ? {} : { workspaceId }),
      },
    });
    const back = new URL(decided.redirectTo);
    expect(back.searchParams.get("state")).toBe("st4te");
    expect(back.searchParams.get("iss")).toBe(ORIGIN);
    const response = await form("/oauth/mcp/token", {
      grant_type: "authorization_code",
      code: back.searchParams.get("code")!,
      redirect_uri: REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
      resource: `${ORIGIN}/mcp`,
    });
    expect(response.status).toBe(200);
    return (await response.json()) as Tokens;
  }

  let rpcId = 0;
  async function rpc(token: string, method: string, params: unknown = {}) {
    const response = await raw("POST", "/mcp", {
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as { result?: any; error?: { message: string } };
  }
  const call = async (token: string, name: string, args: Record<string, unknown>) => {
    const { result, error } = await rpc(token, "tools/call", { name, arguments: args });
    if (error !== undefined) throw new Error(error.message);
    return result as { content: { text: string }[]; isError?: boolean };
  };

  beforeAll(async () => {
    bb = await deployment({ DOCODE_AUTH_SECRET: "test-secret-for-mcp-signing" });
    await bb.person("maya");
    const registered = await raw("POST", "/oauth/mcp/register", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude Code", redirect_uris: [REDIRECT] }),
    });
    expect(registered.status).toBe(201);
    clientId = ((await registered.json()) as { client_id: string }).client_id;
  });
  afterAll(async () => {
    await bb.close();
  });

  it("says how to sign in, and refuses an agent that has not", async () => {
    const refused = await raw("POST", "/mcp", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    );
    const resource = await (await raw("GET", "/.well-known/oauth-protected-resource/mcp")).json();
    expect(resource).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });
    const server = await (await raw("GET", "/.well-known/oauth-authorization-server")).json();
    expect(server).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/mcp/authorize`,
      token_endpoint: `${ORIGIN}/oauth/mcp/token`,
      registration_endpoint: `${ORIGIN}/oauth/mcp/register`,
      code_challenge_methods_supported: ["S256"],
    });
    const bad = await raw("POST", "/mcp", { headers: { authorization: "Bearer docode_mcp_nope" } });
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("sends the browser to sign in, then to the approval page", async () => {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: base64Url(createHash("sha256").update("x".repeat(43)).digest()),
      code_challenge_method: "S256",
      state: "s",
    });
    const signedOut = await bb.request(null, "GET", `/oauth/mcp/authorize?${query}`);
    expect(signedOut.status).toBe(302);
    expect(signedOut.headers.get("location")).toBe(
      `/login?next=${encodeURIComponent(`/connect-agent?${query}`)}`,
    );
    const signedIn = await bb.request("sawyer", "GET", `/oauth/mcp/authorize?${query}`);
    expect(signedIn.headers.get("location")).toBe(`/connect-agent?${query}`);
    // An address the agent did not register is never sent anything.
    query.set("redirect_uri", "https://evil.example/cb");
    const elsewhere = await bb.request("sawyer", "GET", `/oauth/mcp/authorize?${query}`);
    expect(elsewhere.status).toBe(400);
    expect(await elsewhere.text()).toContain("did not register");
    // A client id nobody signed is unknown.
    query.set("client_id", `${clientId.split(".")[0]}.forged`);
    expect((await bb.request("sawyer", "GET", `/oauth/mcp/authorize?${query}`)).status).toBe(400);
  });

  it("lets a signed-in agent start a thread, hear its answer and read it", async () => {
    const tokens = await signIn("full-access");
    expect(tokens.access_token).toMatch(/^docode_mcp_/);
    expect(tokens.scope).toBe("read write");
    const init = await rpc(tokens.access_token, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(init.result).toMatchObject({
      protocolVersion: "2025-06-18",
      serverInfo: { name: "do-code" },
      capabilities: { tools: {} },
    });
    const listed = await rpc(tokens.access_token, "tools/list");
    const names = (listed.result.tools as { name: string }[]).map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "list_threads",
        "start_thread",
        "send_message",
        "read_thread",
        "wait_for_thread",
        "answer_request",
        "stop_thread",
        "read_memory",
        "edit_memory_notes",
        "search_history",
        "list_skills",
      ]),
    );
    // The workspace is the sign-in's, so a tool never asks for one.
    const memory = (listed.result.tools as { name: string; inputSchema: any }[]).find(
      (tool) => tool.name === "edit_memory_notes",
    )!;
    expect(memory.inputSchema.properties.workspaceId).toBeUndefined();

    const started = await call(tokens.access_token, "start_thread", {
      message: "the parrot says hello from outside",
      wait: 20,
    });
    expect(started.isError).toBeUndefined();
    const text = started.content[0]!.text;
    const threadId = /Started thread (\S+)\./.exec(text)![1]!;
    expect(text).toContain("Its answer:");
    expect(text).toContain("the parrot says hello from outside");

    const thread = await bb.api<ThreadSummary>("sawyer", "GET", `/api/v1/threads/${threadId}`);
    expect(thread.createdBy).toBe("sawyer");

    const sent = await call(tokens.access_token, "send_message", {
      threadId,
      message: "and a second word",
      wait: 20,
    });
    expect(sent.content[0]!.text).toContain("and a second word");

    const read = await call(tokens.access_token, "read_thread", { threadId });
    expect(read.content[0]!.text).toContain("### User");
    expect(read.content[0]!.text).toContain("the parrot says hello from outside");

    const listedThreads = await call(tokens.access_token, "list_threads", {});
    expect(listedThreads.content[0]!.text).toContain(threadId);

    await call(tokens.access_token, "edit_memory_notes", {
      action: "add",
      content: "Parrots are green.",
    });
    const remembered = await call(tokens.access_token, "read_memory", {});
    expect(remembered.content[0]!.text).toContain("Parrots are green.");
  });

  it("offers a read-only sign-in only what reads, and refuses its writes", async () => {
    const tokens = await signIn("read-only");
    expect(tokens.scope).toBe("read");
    const listed = await rpc(tokens.access_token, "tools/list");
    const names = (listed.result.tools as { name: string }[]).map((tool) => tool.name);
    expect(names).toContain("read_thread");
    expect(names).not.toContain("start_thread");
    expect(names).not.toContain("edit_memory_notes");
    const refused = await rpc(tokens.access_token, "tools/call", {
      name: "start_thread",
      arguments: { message: "no" },
    });
    expect(refused.error?.message).toContain("no tool");
  });

  it("refreshes, lists and revokes a sign-in", async () => {
    const tokens = await signIn("full-access", "maya");
    const refreshed = await form("/oauth/mcp/token", {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: clientId,
    });
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as Tokens;
    expect(next.access_token).not.toBe(tokens.access_token);
    // The old pair is spent.
    expect((await rpc(next.access_token, "ping")).result).toEqual({});
    const old = await raw("POST", "/mcp", {
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(old.status).toBe(401);
    const again = await form("/oauth/mcp/token", {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: clientId,
    });
    expect(again.status).toBe(400);

    const { clients } = await bb.api<{ clients: McpClient[] }>(
      "maya",
      "GET",
      "/api/v1/mcp/clients",
    );
    expect(clients).toHaveLength(1);
    expect(clients[0]).toMatchObject({
      name: "Claude Code",
      access: "full-access",
      redirectHost: "127.0.0.1:33418",
    });
    // A token cannot manage sign-ins.
    const byToken = await raw("GET", "/api/v1/mcp/clients", {
      headers: { authorization: `Bearer ${next.access_token}` },
    });
    expect(byToken.status).toBe(403);
    await bb.api("maya", "DELETE", `/api/v1/mcp/clients/${clients[0]!.id}`);
    const gone = await raw("POST", "/mcp", {
      headers: { authorization: `Bearer ${next.access_token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(gone.status).toBe(401);
  });

  it("spends a code once, and only with its verifier", async () => {
    const verifier = base64Url(randomBytes(32));
    const authorization = {
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: base64Url(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
    };
    const { csrfToken } = await bb.api<{ csrfToken: string }>(
      "sawyer",
      "POST",
      "/oauth/mcp/approval",
      authorization,
    );
    // Another person's page cannot approve with this one's token.
    const mismatch = await bb.request("maya", "POST", "/oauth/mcp/decision", {
      authorization,
      decision: { _tag: "browser-session", access: "full-access", csrfToken },
    });
    expect(mismatch.status).toBe(400);
    const { redirectTo } = await bb.api<{ redirectTo: string }>(
      "sawyer",
      "POST",
      "/oauth/mcp/decision",
      {
        authorization,
        decision: { _tag: "browser-session", access: "full-access", csrfToken },
      },
    );
    const code = new URL(redirectTo).searchParams.get("code")!;
    const trade = (codeVerifier: string) =>
      form("/oauth/mcp/token", {
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: clientId,
        code_verifier: codeVerifier,
      });
    expect((await trade(base64Url(randomBytes(32)))).status).toBe(400);
    // Presented once with the wrong verifier, it is spent.
    expect((await trade(verifier)).status).toBe(400);
  });
});
