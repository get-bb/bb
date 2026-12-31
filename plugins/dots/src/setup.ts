import { setTimeout as sleep } from "node:timers/promises";
import type { Client } from "@get-bb/plugin";
import type { Connect } from "@get-bb/plugins/connect";
import type { Mcp } from "@get-bb/plugins/mcp";
import type { BbConnection } from "../contract";
import { DotsError } from "./api";

const chatGPT = "https://chatgpt.com/oauth/client.json";
const disconnected = { status: "disconnected" } as const;
type Remote = Pick<Client<typeof Connect>, "status" | "setRemoteAccess">;

export function createSetup(deps: {
  connect: () => Remote | undefined;
  mcp: () => Client<typeof Mcp> | undefined;
  enable: (id: "connect" | "bb--mcp") => Promise<void>;
}) {
  const pending = new Map<string, { url: string; until: number }>();
  const busy = new Set<string>();

  async function endpoint(remote: Remote) {
    const mcp = deps.mcp();
    if (!mcp) throw new DotsError("The bb MCP server is unavailable.");
    const { remoteUrl, authorized } = await mcp
      .connection(chatGPT)
      .catch(() => {
        throw new DotsError(
          "Could not check ChatGPT access. Check your bb account and try again.",
        );
      });
    const status = await remote.status();
    if (
      !status.enabled ||
      !status.paired ||
      status.state !== "connected" ||
      !status.url
    )
      throw new DotsError("Wait for bb connect to come online and try again.");
    const url = new URL(status.url);
    if (
      url.protocol !== "https:" ||
      url.href !== url.origin + "/" ||
      url.origin + "/mcp" !== remoteUrl
    )
      throw new DotsError("Check the remote address in bb connect.");
    return { url: remoteUrl, authorized };
  }

  function current(
    thread: string,
    endpoint: { url: string; authorized: boolean },
  ): BbConnection {
    if (endpoint.authorized) {
      pending.delete(thread);
      return { status: "connected" };
    }
    const sent = pending.get(thread);
    return sent?.url === endpoint.url && sent.until > Date.now()
      ? { status: "pending", url: sent.url }
      : disconnected;
  }

  async function status(thread: string): Promise<BbConnection> {
    const remote = deps.connect();
    if (!remote || !deps.mcp()) return disconnected;
    const state = await remote.status();
    if (!state.paired || !state.enabled || state.state !== "connected")
      return disconnected;
    return current(thread, await endpoint(remote));
  }

  async function start(
    thread: string,
    signal: AbortSignal,
    send: (text: string) => Promise<void>,
  ): Promise<BbConnection> {
    if (busy.has(thread)) throw new DotsError("Setup is already in progress.");
    busy.add(thread);
    try {
      signal.throwIfAborted();
      if (!deps.connect()) await deps.enable("connect");
      const remote = deps.connect();
      if (!remote) throw new DotsError("Turn on bb connect in Settings.");
      let state = await remote.status();
      if (!state.paired)
        throw new DotsError("Sign in to your bb account in Settings first.");
      signal.throwIfAborted();
      if (!state.enabled)
        state = await remote.setRemoteAccess({ enabled: true });
      for (
        let i = 0;
        i < 20 && state.enabled && state.paired && state.state !== "connected";
        i++
      ) {
        await sleep(400, undefined, { signal });
        state = await remote.status();
      }
      if (!state.enabled || !state.paired || state.state !== "connected")
        throw new DotsError(
          "Wait for bb connect to come online and try again.",
        );
      signal.throwIfAborted();
      if (!deps.mcp()) await deps.enable("bb--mcp");
      const result = await endpoint(remote);
      const existing = current(thread, result);
      if (existing.status !== "disconnected") return existing;
      signal.throwIfAborted();
      await send(
        "Please add my bb as a remote MCP server and connect it for this Dot: " +
          result.url +
          "\nUse OAuth and show me the approval link or card so I can sign in myself. Once approved, verify it works with bb’s search tool for “status” and let me know. Don’t change anything else or ask me for credentials.",
      );
      pending.set(thread, { url: result.url, until: Date.now() + 300_000 });
      return { status: "pending", url: result.url };
    } finally {
      busy.delete(thread);
    }
  }

  return { status, start, forget: (thread: string) => pending.delete(thread) };
}
