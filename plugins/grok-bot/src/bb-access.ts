import { setTimeout as sleep } from "node:timers/promises";
import type { Client } from "@get-bb/plugin";
import type { Connect } from "@get-bb/plugins/connect";
import type { Mcp } from "@get-bb/plugins/mcp";
import type { BbAccess } from "../contract";
import type { Api } from "./api";
import { GrokBotError } from "./errors";

const cursor = "https://cursor.com/oauth/mcp-client.json";
const callback = "https://www.cursor.com/agents/mcp/oauth/callback";
const authorize = "https://getbb.app/oauth/authorize";

export function approval(value: string, resource: string) {
  const url = new URL(value);
  const field = (name: string) => {
    const all = url.searchParams.getAll(name);
    return all.length === 1 ? all[0] : null;
  };
  if (
    url.origin + url.pathname !== authorize ||
    url.username ||
    url.password ||
    url.hash ||
    field("client_id") !== cursor ||
    field("redirect_uri") !== callback ||
    field("resource") !== resource ||
    field("response_type") !== "code" ||
    field("code_challenge_method") !== "S256" ||
    field("scope") !== "bb" ||
    !field("code_challenge") ||
    !field("state")
  )
    throw new GrokBotError("Grok Bot returned an unexpected approval page.");
  return url.href;
}

type Remote = Pick<Client<typeof Connect>, "status" | "setRemoteAccess">;
export function createBbAccess(deps: {
  connect: () => Remote | undefined;
  mcp: () => Client<typeof Mcp> | undefined;
  enable: (id: "connect" | "bb--mcp") => Promise<void>;
}) {
  let busy = false;

  async function endpoint() {
    const status = await deps.connect()?.status();
    const mcp = deps.mcp();
    if (!mcp || !status?.enabled || status.state !== "connected") return null;
    const { remoteUrl, authorized } = await mcp.connection(cursor);
    return remoteUrl ? { url: remoteUrl, authorized } : null;
  }
  async function online(signal: AbortSignal) {
    if (!deps.connect()) await deps.enable("connect");
    const remote = deps.connect();
    if (!remote) throw new GrokBotError("Turn on bb connect in Settings.");
    let state = await remote.status();
    if (!state.paired)
      throw new GrokBotError("Sign in to your bb account in Settings first.");
    signal.throwIfAborted();
    if (!state.enabled) state = await remote.setRemoteAccess({ enabled: true });
    for (let i = 0; i < 20 && state.state !== "connected"; i++) {
      await sleep(400, undefined, { signal });
      state = await remote.status();
    }
    signal.throwIfAborted();
    if (!deps.mcp()) await deps.enable("bb--mcp");
    const server = await endpoint();
    if (!server)
      throw new GrokBotError(
        "Wait for bb connect to come online and try again.",
      );
    return server;
  }
  return {
    async status(remote: Api): Promise<BbAccess> {
      const server = await endpoint();
      const row = server && (await remote.connectors.find(server.url));
      if (!row) return "off";
      return row.signedIn && server.authorized ? "on" : "waiting";
    },
    async start(remote: Api) {
      if (busy) throw new GrokBotError("Setup is already in progress.");
      busy = true;
      try {
        const { url, authorized } = await online(remote.active);
        const row =
          (await remote.connectors.find(url)) ??
          (await remote.connectors.add(url));
        if (row.signedIn && authorized) return null;
        const page = await remote.connectors.signIn(row.id, callback);
        if (!page)
          throw new GrokBotError(
            "Grok Bot couldn’t start the sign-in. Remove bb under connectors in Grok Bot, then try again.",
          );
        return approval(page, url);
      } finally {
        busy = false;
      }
    },
    async remove(remote: Api) {
      const server = await endpoint();
      if (!server)
        throw new GrokBotError(
          "bb connect is offline. Remove bb under connectors in Grok Bot instead.",
        );
      const row = await remote.connectors.find(server.url);
      if (row) await remote.connectors.remove(row.id);
    },
  };
}
