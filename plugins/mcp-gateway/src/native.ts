import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Scope } from "./access.js";
import { TOKEN_HEADER } from "./tokens.js";
import type { SessionTokens } from "./tokens.js";

export const NATIVE_SERVER_NAME = "bb";

export const NATIVE_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface NativeMcpOptions {
  route: string;
  tokens: SessionTokens;
  hasConnectionFor(scope: Scope): boolean;
}

export function contributeNativeMcpServer(
  bb: BbPluginApi,
  options: NativeMcpOptions,
): void {
  bb.agents.experimental_contributeMcpServers((context) => {
    const scope: Scope = {
      threadId: context.thread.id,
      projectId: context.project.id,
    };
    if (!options.hasConnectionFor(scope)) return null;
    return [
      {
        name: NATIVE_SERVER_NAME,
        route: options.route,
        headers: {
          [TOKEN_HEADER]: options.tokens.forThread({
            threadId: context.thread.id,
            projectId: context.project.id,
            hostId: context.host?.id ?? null,
            ttlMs: NATIVE_TOKEN_TTL_MS,
          }),
        },
      },
    ];
  });
}
