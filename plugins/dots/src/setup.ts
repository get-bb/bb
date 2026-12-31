import { setTimeout as sleep } from "node:timers/promises";
import type { Client } from "@get-bb/plugin";
import type { Connect } from "@get-bb/plugins/connect";
import type { Mcp } from "@get-bb/plugins/mcp";
import type { BbConnection, BbSetup } from "../contract";
import { DotsError } from "./api";
import { chatGPT, type Handoff } from "./connector";

const disconnected = { status: "disconnected" } as const;
type Remote = Pick<Client<typeof Connect>, "status" | "setRemoteAccess">;

export function createSetup(deps: {
  connect: () => Remote | undefined;
  mcp: () => Client<typeof Mcp> | undefined;
  enable: (id: "connect" | "bb--mcp") => Promise<void>;
}) {
  let pending: { url: string; until: number; result: Handoff } | undefined;
  let busy = false;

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

  async function current(
    server: { url: string; authorized: boolean },
    linked: () => Promise<boolean>,
  ): Promise<BbConnection> {
    if (
      server.authorized &&
      (await linked().catch(() => {
        throw new DotsError("Could not check the connection in ChatGPT.");
      }))
    ) {
      pending = undefined;
      return { status: "connected" };
    }
    if (pending && pending.url === server.url && pending.until > Date.now())
      return { status: "pending", url: server.url, step: pending.result.step };
    pending = undefined;
    return disconnected;
  }

  async function status(linked: () => Promise<boolean>): Promise<BbConnection> {
    const remote = deps.connect();
    if (!remote || !deps.mcp()) return disconnected;
    const state = await remote.status();
    if (!state.paired || !state.enabled || state.state !== "connected")
      return disconnected;
    return current(await endpoint(remote), linked);
  }

  async function start(
    signal: AbortSignal,
    linked: () => Promise<boolean>,
    register: (url: string) => Promise<Handoff>,
  ): Promise<BbSetup> {
    if (busy) throw new DotsError("Setup is already in progress.");
    busy = true;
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
      const server = await endpoint(remote);
      const existing = await current(server, linked);
      signal.throwIfAborted();
      if (existing.status === "connected") return existing;
      const result = pending?.result ?? (await register(server.url));
      signal.throwIfAborted();
      if (!pending)
        pending = { url: server.url, until: Date.now() + 300_000, result };
      return result.step === "approve"
        ? { status: "authorize", authorizationUrl: result.authorizationUrl }
        : { status: "pending", url: server.url, step: result.step };
    } finally {
      busy = false;
    }
  }
  return {
    status,
    start,
    reset() {
      pending = undefined;
    },
  };
}
