import { createHash, randomBytes } from "node:crypto";
import {
  createNodeBbSdk,
  createNodeWebsocketFactory,
  createRequestTimeoutFetch,
  DEFAULT_BB_REQUEST_TIMEOUT_MS,
  type BbSdk,
  type FetchImplementation,
} from "@bb/sdk";
import type { ExperimentalPluginRpcCaller } from "@get-bb/plugin-sdk";
import { writeActingFor } from "../access/principal.js";
import { currentActor } from "./plugin-actor.js";

export const PLUGIN_RPC_CALLER_HEADER = "x-bb-plugin-caller";
/** Who a plugin's request is for. Only read beside a valid plugin token. */
export const PLUGIN_ACTING_FOR_HEADER = "x-bb-plugin-acting-for";

export interface PluginRpcCallerCredential {
  readonly token: string;
  revoke(): void;
}

export type PluginRpcCallerResolution =
  | { ok: true; caller: ExperimentalPluginRpcCaller }
  | { ok: false };

export interface PluginRpcCallerRegistry {
  issue(pluginId: string): PluginRpcCallerCredential;
  resolve(token: string | undefined): PluginRpcCallerResolution;
}

function tokenKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createPluginRpcCallerRegistry(): PluginRpcCallerRegistry {
  const callers = new Map<string, string>();
  return {
    issue(pluginId) {
      const token = randomBytes(32).toString("base64url");
      const key = tokenKey(token);
      callers.set(key, pluginId);
      return {
        token,
        revoke() {
          callers.delete(key);
        },
      };
    },
    resolve(token) {
      if (token === undefined) return { ok: true, caller: { kind: "client" } };
      const pluginId = callers.get(tokenKey(token));
      return pluginId === undefined
        ? { ok: false }
        : { ok: true, caller: { kind: "plugin", pluginId } };
    },
  };
}

export function createPluginRpcCallerSdk(args: {
  baseUrl: string;
  token: string;
  fetch?: FetchImplementation;
}): BbSdk {
  const timeoutFetch = createRequestTimeoutFetch({
    timeoutMs: DEFAULT_BB_REQUEST_TIMEOUT_MS,
    fetch: args.fetch,
  });
  return createNodeBbSdk({
    baseUrl: args.baseUrl,
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set(PLUGIN_RPC_CALLER_HEADER, args.token);
      const actor = currentActor();
      if (actor !== null)
        headers.set(PLUGIN_ACTING_FOR_HEADER, writeActingFor(actor));
      return timeoutFetch(input, { ...init, headers });
    },
    websocket: createNodeWebsocketFactory({
      headers: () => ({ [PLUGIN_RPC_CALLER_HEADER]: args.token }),
    }),
  });
}
