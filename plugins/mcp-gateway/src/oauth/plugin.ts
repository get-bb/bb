import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Context } from "hono";
import type { ConnectionStore, ResolvedConnection } from "../connections.js";
import type { Gateway } from "../engine/gateway.js";
import type { UpstreamTarget } from "../engine/upstream.js";
import type { SecretBox } from "../secrets.js";
import { SignInError } from "./errors.js";
import { createOAuthManager } from "./manager.js";
import type { OAuthManager } from "./manager.js";
import { createOrganization } from "./org.js";
import type { Organization } from "./org.js";
import {
  CALLBACK_PATH,
  CLIENT_DOCUMENT_PATH,
  createOrigins,
} from "./origins.js";
import { callbackPage } from "./pages.js";
import {
  ORGANIZATION_ID,
  SIGN_IN_CHANNEL,
  createSignInService,
} from "./sign-in.js";
import type { SignInEvent, SignInService } from "./sign-in.js";
import { createOAuthStore } from "./store.js";

export interface SignInWiring {
  oauth: OAuthManager;
  organization: Organization;
  signIn: SignInService;
  onChanged(listener: (event: SignInEvent) => void): () => void;
  target(connection: ResolvedConnection): UpstreamTarget;
}

export function withSignIn(
  target: UpstreamTarget,
  oauth: OAuthManager,
): UpstreamTarget {
  return {
    ...target,
    authorize: oauth.authorize(
      target,
      Object.keys(target.headers).some(
        (name) => name.toLowerCase() === "authorization",
      ),
    ),
  };
}

function requestOrigins(context: Context): string[] {
  const forwardedHost = context.req
    .header("x-forwarded-host")
    ?.split(",", 1)[0]
    ?.trim();
  const hosts = [forwardedHost, context.req.header("host")];
  const origins: string[] = [];
  for (const host of hosts) {
    if (host === undefined || host === "") continue;
    try {
      origins.push(new URL(`https://${host}`).origin);
    } catch {}
  }
  return origins;
}

export function setUpSignIn(
  bb: Pick<BbPluginApi, "http" | "pluginId" | "realtime" | "sdk" | "server">,
  deps: {
    db: Parameters<typeof createOAuthStore>[0];
    box: SecretBox;
    connections: ConnectionStore;
    gateway(): Gateway;
    toTarget(connection: ResolvedConnection): UpstreamTarget;
    log(event: string, detail?: Record<string, unknown>): void;
  },
): SignInWiring {
  const store = createOAuthStore(deps.db, deps.box);
  const origins = createOrigins(bb);
  const organization = createOrganization({
    store,
    log: deps.log,
    onEnded: () =>
      bb.realtime.publish(SIGN_IN_CHANNEL, {
        connectionId: ORGANIZATION_ID,
        outcome: "ended",
        message: null,
      } satisfies SignInEvent),
  });
  const oauth = createOAuthManager({
    store,
    log: deps.log,
    organization,
    clientDocument: async () =>
      origins.reachableClientDocument(await origins.pick(undefined)),
    onLapsed: (connection) =>
      bb.realtime.publish(SIGN_IN_CHANNEL, {
        connectionId: connection.id,
        outcome: "ended",
        message: null,
      } satisfies SignInEvent),
  });
  const listeners = new Set<(event: SignInEvent) => void>();
  const target = (connection: ResolvedConnection): UpstreamTarget =>
    withSignIn(deps.toTarget(connection), oauth);
  const signIn = createSignInService({
    connections: deps.connections,
    oauth,
    organization,
    origins,
    gateway: deps.gateway,
    target,
    changed: (event) => {
      bb.realtime.publish(SIGN_IN_CHANNEL, event);
      for (const listener of [...listeners]) listener(event);
    },
  });

  bb.http.route(
    "GET",
    CALLBACK_PATH,
    async (context) => {
      try {
        const signedIn = await signIn.finish(
          new URL(context.req.url).searchParams,
        );
        return callbackPage({
          ok: true,
          title: `Signed in to ${signedIn.name}`,
          detail: "You can close this tab and go back to bb.",
        });
      } catch (error) {
        if (!(error instanceof SignInError)) {
          deps.log("oauth-callback-failed", {
            error: error instanceof Error ? error.name : "unknown",
          });
        }
        return callbackPage({
          ok: false,
          title: "The sign-in did not finish",
          detail:
            error instanceof SignInError
              ? error.message
              : "Something went wrong in bb. Start the sign-in again.",
        });
      }
    },
    { auth: "local" },
  );

  bb.http.route(
    "GET",
    CLIENT_DOCUMENT_PATH,
    async (context) => {
      const known = await origins.known();
      const origin = requestOrigins(context).find((candidate) =>
        known.includes(candidate),
      );
      if (origin === undefined)
        return context.json({ error: "not_found" }, 404);
      return context.json(origins.clientDocument(origin), 200, {
        "cache-control": "public, max-age=3600",
      });
    },
    { auth: "none" },
  );

  return {
    oauth,
    organization,
    signIn,
    target,
    onChanged: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
