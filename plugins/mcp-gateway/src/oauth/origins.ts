import type { Client, Server, System } from "@get-bb/plugin";
import { z } from "zod";
import { SignInError } from "./errors.js";
import { addressKind, systemResolve } from "./guard.js";
import type { Resolve } from "./guard.js";

export const CALLBACK_PATH = "/oauth/callback";
export const CLIENT_DOCUMENT_PATH = "/oauth/client.json";

const DOCUMENT_CHECK_TIMEOUT_MS = 5_000;
const DOCUMENT_REACHABLE_TTL_MS = 10 * 60_000;
const DOCUMENT_UNREACHABLE_TTL_MS = 60_000;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export const clientDocumentSchema = z.object({
  client_id: z.string(),
  client_name: z.string(),
  client_uri: z.string(),
  redirect_uris: z.array(z.string()),
  grant_types: z.array(z.string()),
  response_types: z.array(z.string()),
  token_endpoint_auth_method: z.literal("none"),
  token_endpoint_auth_methods_supported: z.tuple([z.literal("none")]),
});
export type ClientDocument = z.infer<typeof clientDocumentSchema>;

export interface Origins {
  known(): Promise<string[]>;

  pick(requested: string | undefined): Promise<string>;
  callbackUrl(origin: string): string;
  clientDocument(origin: string): ClientDocument;

  reachableClientDocument(origin: string): Promise<string | null>;
}

function originOf(address: string | null | undefined): string | null {
  if (address === null || address === undefined) return null;
  try {
    const url = new URL(address);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

export function isLoopbackOrigin(origin: string): boolean {
  const url = new URL(origin);
  return (
    url.protocol === "http:" &&
    (LOOPBACK_HOSTS.has(url.hostname) || url.hostname.endsWith(".localhost"))
  );
}

export function createOrigins(
  bb: {
    pluginId: string;
    server: Pick<Client<typeof Server>, "appUrl" | "loopbackBaseUrl">;
    system: Pick<Client<typeof System>, "config">;
  },
  options: { fetch?: typeof fetch; resolve?: Resolve; now?: () => number } = {},
): Origins {
  const fetcher = options.fetch ?? fetch;
  const resolve = options.resolve ?? systemResolve;
  const now = options.now ?? Date.now;
  const base = `/api/v1/plugins/${bb.pluginId}/http`;
  const checked = new Map<string, { url: string | null; until: number }>();

  const known = async (): Promise<string[]> => {
    const origins = new Set<string>();
    const add = (address: string | null | undefined): void => {
      const origin = originOf(address);
      if (origin !== null) origins.add(origin);
    };
    add(bb.server.appUrl);
    try {
      const config = await bb.system.config();
      for (const route of config.routes) add(route.url);
      add(config.serverAccess.effectiveUrl);
      for (const provider of config.serverAccess.providers)
        provider.urls.forEach(add);
    } catch {}
    add(bb.server.loopbackBaseUrl);
    return [...origins];
  };
  const callbackUrl = (origin: string): string =>
    `${origin}${base}${CALLBACK_PATH}`;
  const documentUrl = (origin: string): string =>
    `${origin}${base}${CLIENT_DOCUMENT_PATH}`;
  const clientDocument = (origin: string): ClientDocument => ({
    client_id: documentUrl(origin),
    client_name: "bb",
    client_uri: origin,
    redirect_uris: [callbackUrl(origin)],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    token_endpoint_auth_methods_supported: ["none"],
  });

  return {
    known,
    callbackUrl,
    clientDocument,
    async pick(requested) {
      const all = await known();
      const usable = all.filter(
        (candidate) =>
          candidate.startsWith("https://") || isLoopbackOrigin(candidate),
      );
      const fallback =
        usable.find((candidate) => candidate.startsWith("https://")) ??
        new URL(bb.server.loopbackBaseUrl).origin;
      if (requested === undefined) return fallback;
      const origin = originOf(requested);
      if (
        origin === null ||
        new URL(requested).origin !== requested.replace(/\/$/u, "") ||
        !(all.includes(origin) || isLoopbackOrigin(origin))
      ) {
        throw new SignInError(
          "bad_origin",
          `bb does not answer at ${requested}. Use one of: ${usable.join(", ")}`,
        );
      }
      if (!origin.startsWith("https://") && !isLoopbackOrigin(origin)) {
        const hint = fallback.startsWith("https://")
          ? `Leave the origin out to use ${fallback}, or open bb over https.`
          : `Leave the origin out to use ${fallback} and paste the final address back into bb, or open bb over https.`;
        throw new SignInError(
          "bad_origin",
          `A sign-in can only come back to an https address or to this machine, and ${origin} is neither. ${hint}`,
        );
      }
      return origin;
    },
    async reachableClientDocument(origin) {
      if (!origin.startsWith("https://")) return null;
      const cached = checked.get(origin);
      if (cached !== undefined && cached.until > now()) return cached.url;
      const url = documentUrl(origin);
      let reachable = false;
      try {
        if (
          (await addressKind(new URL(origin).hostname, resolve)) === "public"
        ) {
          const response = await fetcher(url, {
            headers: { accept: "application/json" },
            redirect: "error",
            signal: AbortSignal.timeout(DOCUMENT_CHECK_TIMEOUT_MS),
          });
          const served = clientDocumentSchema.safeParse(
            response.ok ? await response.json() : null,
          );
          reachable = served.success && served.data.client_id === url;
        }
      } catch {}
      checked.set(origin, {
        url: reachable ? url : null,
        until:
          now() +
          (reachable ? DOCUMENT_REACHABLE_TTL_MS : DOCUMENT_UNREACHABLE_TTL_MS),
      });
      return reachable ? url : null;
    },
  };
}
