import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { TOKEN_HEADER } from "./tokens.js";
import type { SessionTokens } from "./tokens.js";

export const NATIVE_SERVER_NAME = "bb";

export const NATIVE_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const REMEMBERED_THREADS_MAX = 2048;

export interface NativeMcpOptions {
  route: string;
  tokens: SessionTokens;
  hasEnabledConnection: () => boolean;
  now?: () => number;
}

export function contributeNativeMcpServer(
  bb: BbPluginApi,
  options: NativeMcpOptions,
): void {
  const now = options.now ?? Date.now;
  const minted = new Map<string, { token: string; expiresAt: number }>();
  const tokenFor = (threadId: string): string => {
    const known = minted.get(threadId);
    if (
      known !== undefined &&
      known.expiresAt - now() > NATIVE_TOKEN_TTL_MS / 2
    ) {
      return known.token;
    }
    const token = options.tokens.mint({
      threadId,
      ttlMs: NATIVE_TOKEN_TTL_MS,
    });
    minted.delete(threadId);
    minted.set(threadId, { token, expiresAt: now() + NATIVE_TOKEN_TTL_MS });
    for (const oldest of minted.keys()) {
      if (minted.size <= REMEMBERED_THREADS_MAX) break;
      minted.delete(oldest);
    }
    return token;
  };
  bb.agents.experimental_contributeMcpServers((context) => {
    if (!options.hasEnabledConnection()) return null;
    return [
      {
        name: NATIVE_SERVER_NAME,
        route: options.route,
        headers: { [TOKEN_HEADER]: tokenFor(context.thread.id) },
      },
    ];
  });
}
