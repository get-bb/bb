import { expect, it, vi } from "vitest";
import { client } from "./api";
import { createBbAccess } from "./bb-access";

vi.mock("node:timers/promises", () => ({ setTimeout: async () => undefined }));

const url = "https://bee.example/mcp";
const allowed = "GROK_BOT_TOOL_PERMISSION_ALWAYS_ALLOW";
function page(change: Record<string, string> = {}) {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: "https://cursor.com/oauth/mcp-client.json",
    redirect_uri: "https://www.cursor.com/agents/mcp/oauth/callback",
    code_challenge: "challenge",
    code_challenge_method: "S256",
    scope: "bb",
    resource: url,
    state: "private",
    ...change,
  });
  return "https://getbb.app/oauth/authorize?" + query;
}
function fixture() {
  const other = { id: 7, name: "X", url: "https://api.x.com/mcp" };
  let servers: object[] = [other];
  const calls: [string, unknown][] = [];
  const state = { authUrl: page(), saved: allowed, signedIn: false };
  const request: typeof fetch = async (address, init) => {
    const method = String(address).split("/").at(-1)!;
    const input = JSON.parse(String(init?.body));
    calls.push([method, input]);
    const answer = {
      GetAvailableMcpServers: () => ({
        servers: servers.map((s) => ({
          ...s,
          userHasAccessToken: state.signedIn,
        })),
      }),
      AddMcpServer: () => {
        const { url } = JSON.parse(input.serverConfigJson);
        servers = [other, { id: 9, name: input.name, url }];
        return { added: { serverId: "9" } };
      },
      SetGrokBotMcpToolPermissions: () => ({
        server: { policy: { tools: input.tools, writes: state.saved } },
      }),
      CheckHttpMcpStatus: () => ({ statuses: [{ authUrl: state.authUrl }] }),
      DeleteMcpServer: () => {
        servers = [other];
        return {};
      },
    }[method];
    return Response.json(answer?.() ?? {}, { status: answer ? 200 : 404 });
  };
  const signal = new AbortController().signal;
  const remote = client(
    { user: "u", access: "token", team: null, signal },
    signal,
    request,
  );
  const connection = {
    state: "disconnected" as "disconnected" | "connected",
    paired: true,
    enabled: false,
    url: "https://bee.example",
    handle: "bee",
    dashboardUrl: "https://example",
    lastError: null,
    nextRetryAt: null,
    since: 0,
    remoteClients: 0,
    lastRemoteActivityAt: null,
    shares: [],
  };
  const grant = { remoteUrl: url, authorized: false };
  const on = new Set<string>();
  const enable = vi.fn(async (id: string) => void on.add(id));
  const access = createBbAccess({
    connect: () =>
      on.has("connect")
        ? {
            status: async () => connection,
            setRemoteAccess: async () =>
              Object.assign(connection, { enabled: true, state: "connected" }),
          }
        : undefined,
    mcp: () =>
      on.has("bb--mcp") ? { connection: async () => grant } : undefined,
    enable,
  });
  return { access, calls, connection, enable, grant, remote, state };
}
const names = (calls: [string, unknown][]) => calls.map(([name]) => name);

it("adds bb once, allows its tools, and is on only when both sides agree", async () => {
  const f = fixture();
  expect(await f.access.status(f.remote)).toBe("off");
  expect(f.enable).not.toHaveBeenCalled();
  expect(await f.access.start(f.remote)).toBe(page());
  expect(f.enable.mock.calls).toEqual([["connect"], ["bb--mcp"]]);
  expect(f.calls).toContainEqual([
    "AddMcpServer",
    {
      name: "bb",
      serverConfigJson: JSON.stringify({ url }),
      surface: "GROK_BOT",
    },
  ]);
  expect(f.calls).toContainEqual([
    "SetGrokBotMcpToolPermissions",
    expect.objectContaining({
      serverId: "9",
      tools: expect.objectContaining({ read: allowed, run: allowed }),
      writes: allowed,
    }),
  ]);
  expect(await f.access.status(f.remote)).toBe("waiting");
  expect(await f.access.start(f.remote)).toBe(page());
  expect(names(f.calls).filter((n) => n === "AddMcpServer")).toHaveLength(1);
  f.state.signedIn = true;
  expect(await f.access.status(f.remote)).toBe("waiting");
  f.grant.authorized = true;
  expect(await f.access.status(f.remote)).toBe("on");
  expect(await f.access.start(f.remote)).toBeNull();
  await f.access.remove(f.remote);
  expect(f.calls).toContainEqual([
    "DeleteMcpServer",
    { serverId: "9", surface: "GROK_BOT" },
  ]);
  expect(await f.access.status(f.remote)).toBe("off");
});

it("takes the connector back when its permission isn't saved", async () => {
  const f = fixture();
  f.state.saved = "GROK_BOT_TOOL_PERMISSION_NEEDS_APPROVAL";
  await expect(f.access.start(f.remote)).rejects.toThrow(/permission for bb/);
  expect(names(f.calls).slice(-2)).toEqual([
    "SetGrokBotMcpToolPermissions",
    "DeleteMcpServer",
  ]);
  expect(names(f.calls)).not.toContain("CheckHttpMcpStatus");
});

it("opens only bb's approval page for this bb and Grok Bot", async () => {
  const f = fixture();
  for (const bad of [
    page({ resource: "https://other.example/mcp" }),
    page({ client_id: "https://evil.example/client.json" }),
    page({ redirect_uri: "https://evil.example/callback" }),
    page().replace("getbb.app", "getbb.example"),
  ]) {
    f.state.authUrl = bad;
    await expect(f.access.start(f.remote)).rejects.toThrow(/unexpected/);
  }
});

it("adds nothing until this bb is paired", async () => {
  const f = fixture();
  f.connection.paired = false;
  await expect(f.access.start(f.remote)).rejects.toThrow(/Sign in/);
  expect(f.calls).toEqual([]);
});
