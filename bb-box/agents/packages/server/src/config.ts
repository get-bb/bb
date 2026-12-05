import type { EchoReply } from "./models.ts";

/** Deployment settings, read from the environment of whichever runtime hosts the server. */
export type Config = {
  /** Public origin of the app, for example https://code.example.com. */
  readonly baseUrl: string | undefined;
  /**
   * Signs links and seals what plugins keep secret. A deployment on Node does not start without
   * it; bb box derives it from the app's own secret.
   */
  readonly authSecret: string | undefined;
  readonly openrouterApiKey: string | undefined;
  /** OpenRouter model id new threads use, unless whoever starts one chose their own. */
  readonly defaultModel: string | undefined;
  /**
   * The context window of the built-in echo model, in tokens, from `AGENTS_ECHO_CONTEXT_WINDOW`:
   * small, a thread on it is compacted after a few long messages, as tests need. Default: pi-ai's.
   */
  readonly echoContextWindow: number | undefined;
  /**
   * How fast the built-in echo model writes, in tokens a second, from
   * `AGENTS_ECHO_TOKENS_PER_SECOND`. Default 60, which reads like a model; tests ask for far
   * more, so that a turn takes no longer than its work.
   */
  readonly echoTokensPerSecond: number | undefined;
  /**
   * A file that, while it is there, holds a reply of the built-in echo model to a message with a
   * line `/stall` after its first words (`AGENTS_ECHO_STALL_WHILE`): for tests that stop the
   * server in the middle of a reply.
   */
  readonly echoStallWhile: string | undefined;
  /**
   * Written-out replies for the built-in echo model, from `AGENTS_ECHO_REPLIES` (JSON: a message
   * as sent, to what is answered to it), for pictures of the app with realistic threads.
   */
  readonly echoReplies: Readonly<Record<string, EchoReply>> | undefined;
  /** The echo model shown as another, from `AGENTS_ECHO_MODEL` (`provider/id|Name`). */
  readonly echoModel:
    | { readonly provider: string; readonly id: string; readonly name: string }
    | undefined;
  /**
   * The connector a thread's own sandbox comes from when nobody has chosen, by id, or `none`.
   * Default `none`: a thread has no machine. Connectors come from plugins, so any name is
   * taken here.
   */
  readonly sandbox: string;
  /** The connectors on offer, by id. Undefined: every one that has what it needs. */
  readonly sandboxKinds: readonly string[] | undefined;
  /** Whether the server's machines can reach the internet. Default true. */
  readonly sandboxNetwork: boolean;
  /** Connectors and skill installs may reach this machine and private networks. */
  readonly allowPrivateHosts: boolean;
  /**
   * How long a thread nobody writes in waits before it settles by itself, in milliseconds, in
   * place of the days the server chose. For a deployment that is being tested.
   */
  readonly autoSettleMs: number | undefined;
  /**
   * Where links the server signs are served (`AGENTS_LINKS_URL`): a page, a picture or a file at
   * `<it>/pages/...`, a place to upload to at `<it>/uploads/...`. Unset: on the app's own origin,
   * at `/api/v1/pages/...` and `/api/v1/uploads/...`.
   */
  readonly linksUrl: string | undefined;
};

/**
 * The connectors named in `AGENTS_SANDBOX_KINDS`. Any name is taken here: the connectors come
 * from plugins, and the machines plugin says which names none of them has.
 */
function sandboxKinds(
  value: string | undefined,
): readonly string[] | undefined {
  const names = (value ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  return names.length === 0 ? undefined : names;
}

function readEchoReplies(
  json: string | undefined,
): Record<string, EchoReply> | undefined {
  if (json === undefined) return undefined;
  const value: unknown = JSON.parse(json);
  if (typeof value !== "object" || value === null) return undefined;
  return value as Record<string, EchoReply>;
}

function readEchoModel(value: string | undefined) {
  const match =
    value === undefined ? null : /^([^/|]+)\/([^|]+)\|(.+)$/.exec(value.trim());
  return match === null
    ? undefined
    : { provider: match[1]!, id: match[2]!, name: match[3]! };
}

export function readConfig(env: Record<string, string | undefined>): Config {
  const optional = (name: string) => (env[name] === "" ? undefined : env[name]);
  return {
    baseUrl: optional("AGENTS_BASE_URL"),
    authSecret: optional("AGENTS_AUTH_SECRET"),
    openrouterApiKey: optional("OPENROUTER_API_KEY"),
    defaultModel: optional("AGENTS_DEFAULT_MODEL"),
    echoContextWindow:
      Number(optional("AGENTS_ECHO_CONTEXT_WINDOW")) > 0
        ? Number(env.AGENTS_ECHO_CONTEXT_WINDOW)
        : undefined,
    echoTokensPerSecond:
      Number(optional("AGENTS_ECHO_TOKENS_PER_SECOND")) > 0
        ? Number(env.AGENTS_ECHO_TOKENS_PER_SECOND)
        : undefined,
    echoStallWhile: optional("AGENTS_ECHO_STALL_WHILE") || undefined,
    echoReplies: readEchoReplies(optional("AGENTS_ECHO_REPLIES")),
    echoModel: readEchoModel(optional("AGENTS_ECHO_MODEL")),
    sandbox: optional("AGENTS_SANDBOX")?.trim() || "none",
    sandboxKinds: sandboxKinds(optional("AGENTS_SANDBOX_KINDS")),
    sandboxNetwork: !["off", "0", "false", "none"].includes(
      (optional("AGENTS_SANDBOX_NETWORK") ?? "on").toLowerCase(),
    ),
    allowPrivateHosts: env.AGENTS_ALLOW_PRIVATE_HOSTS === "1",
    autoSettleMs:
      Number(optional("AGENTS_AUTO_SETTLE_MS")) > 0
        ? Number(optional("AGENTS_AUTO_SETTLE_MS"))
        : undefined,
    linksUrl: optional("AGENTS_LINKS_URL")?.replace(/\/+$/, ""),
  };
}
