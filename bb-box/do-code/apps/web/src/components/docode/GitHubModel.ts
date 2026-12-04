/**
 * Do Code's own: what the GitHub settings page knows that is not drawing. The shapes are the
 * `github` plugin's (`plugins/github/contract.ts`); the token itself is in none of them.
 */

/** `github.connection`, and what `connect` and a finished `pollConnect` answer with. */
export interface GitHubConnection {
  readonly connected: boolean;
  readonly login?: string;
  readonly name?: string;
  readonly avatarUrl?: string;
  /** A classic or OAuth token's scopes. A fine-grained token has none to list. */
  readonly scopes?: ReadonlyArray<string>;
  readonly expiresAt?: number;
  readonly connectedAt?: number;
  /** Whether the server can hand out a code to type in at GitHub. */
  readonly deviceFlow?: boolean;
}

/** `github.startConnect`: the code, where to type it, and how often to ask about it. */
export interface GitHubDeviceCode {
  readonly userCode: string;
  readonly verificationUri: string;
  readonly expiresAt: number;
  /** Seconds between two polls. */
  readonly interval: number;
}

/** `github.pollConnect`. */
export interface GitHubDevicePoll {
  readonly status: "pending" | "done" | "expired" | "denied";
  readonly interval?: number;
  readonly connection?: GitHubConnection;
}

/** How waiting on a code ended. */
export type GitHubDeviceOutcome =
  | { readonly kind: "done"; readonly connection: GitHubConnection | null }
  | { readonly kind: "expired" }
  | { readonly kind: "denied" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly message: string };

/** GitHub asks for at least a second between polls; a server's odd answer does not stall us. */
const MIN_INTERVAL_S = 1;
const MAX_INTERVAL_S = 60;
/** Polls that may fail one after another (the network, a restart) before the wait gives up. */
export const DEVICE_POLL_FAILURES = 3;
/** How long past the code's own end the page still asks, in case its clock runs ahead. */
const EXPIRY_GRACE_MS = 30_000;

export const pollDelayMs = (
  interval: number | undefined,
  otherwise = 5,
): number => {
  const seconds =
    typeof interval === "number" && Number.isFinite(interval)
      ? interval
      : otherwise;
  return Math.min(MAX_INTERVAL_S, Math.max(MIN_INTERVAL_S, seconds)) * 1000;
};

/**
 * Ask whether the code has been typed in, at the pace the server gives, until it has, it is
 * refused, it runs out, or the person cancels (`signal`). The first question waits one
 * interval, as GitHub asks. `sleep` resolves early when the signal aborts.
 */
export async function waitForDeviceCode(options: {
  readonly code: GitHubDeviceCode;
  readonly poll: (signal: AbortSignal) => Promise<GitHubDevicePoll>;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly now: () => number;
  readonly signal: AbortSignal;
}): Promise<GitHubDeviceOutcome> {
  const { code, poll, sleep, now, signal } = options;
  let delay = pollDelayMs(code.interval);
  let failures = 0;
  for (;;) {
    await sleep(delay, signal);
    if (signal.aborted) return { kind: "cancelled" };
    if (now() >= code.expiresAt + EXPIRY_GRACE_MS) return { kind: "expired" };
    let answer: GitHubDevicePoll;
    try {
      answer = await poll(signal);
    } catch (cause) {
      if (signal.aborted) return { kind: "cancelled" };
      failures += 1;
      if (failures >= DEVICE_POLL_FAILURES) {
        const said =
          cause instanceof Error && cause.message.length > 0
            ? cause.message
            : null;
        return {
          kind: "failed",
          message: said ?? "Could not ask the server about the code.",
        };
      }
      continue;
    }
    failures = 0;
    // An answer that arrives after cancelling still counts when it says the account is
    // connected: the server has it by then, and the page must not say otherwise.
    if (answer.status === "done")
      return { kind: "done", connection: answer.connection ?? null };
    if (signal.aborted) return { kind: "cancelled" };
    if (answer.status === "expired") return { kind: "expired" };
    if (answer.status === "denied") return { kind: "denied" };
    delay = pollDelayMs(answer.interval, delay / 1000);
  }
}

/** What the page says when a code did not end in a connection; nothing for the other ends. */
export function deviceOutcomeMessage(
  outcome: GitHubDeviceOutcome,
): string | null {
  switch (outcome.kind) {
    case "expired":
      return "The code ran out before it was used. Get a new code to try again.";
    case "denied":
      return "GitHub was told not to connect this account. Get a new code if that was a mistake.";
    case "failed":
      return `${outcome.message.replace(/[.\s]+$/, "")}. Get a new code to try again.`;
    default:
      return null;
  }
}

/** The name beside the picture: the profile's name where there is one, else the login. */
export const connectionTitle = (connection: GitHubConnection): string =>
  connection.name !== undefined && connection.name.trim().length > 0
    ? connection.name
    : (connection.login ?? "GitHub account");

/** The letter drawn where the picture is missing or does not load. */
export const avatarLetter = (connection: GitHubConnection): string =>
  (connection.login ?? connection.name ?? "?").trim().charAt(0).toUpperCase() ||
  "?";

/**
 * Whether a token that lists its scopes can push and open pull requests. `null` where the
 * token lists none (a fine-grained token, whose permissions are set at GitHub).
 */
export function canWriteRepositories(
  scopes: ReadonlyArray<string> | undefined,
): boolean | null {
  if (scopes === undefined) return null;
  return scopes.some((scope) => scope === "repo" || scope === "public_repo");
}

/** What the page says about what the token may do, under the list of its scopes. */
export function scopesNote(
  scopes: ReadonlyArray<string> | undefined,
): string | null {
  const writes = canWriteRepositories(scopes);
  if (writes === null) {
    return "GitHub does not list scopes for this kind of token. What it may do is set on the token at GitHub.";
  }
  if (!writes) {
    return "This token lacks the repo scope, so GitHub will refuse pushes and pull requests. Disconnect and connect a token that has it.";
  }
  return scopes?.includes("repo")
    ? null
    : "This token has public_repo only: it reaches public repositories and not private ones.";
}

/** A token that is about to stop working, or has: said beside the account. */
export function expiryNote(
  expiresAt: number | undefined,
  now: number,
  day: (at: number) => string,
): { readonly tone: "muted" | "warning"; readonly text: string } | null {
  if (expiresAt === undefined) return null;
  if (expiresAt <= now) {
    return {
      tone: "warning",
      text: `The token ran out on ${day(expiresAt)}. Disconnect and connect a new one.`,
    };
  }
  const soon = expiresAt - now < 7 * 24 * 60 * 60 * 1000;
  return {
    tone: soon ? "warning" : "muted",
    text: `The token runs out on ${day(expiresAt)}.`,
  };
}

/** A pasted token as it is sent: without the spaces and line ends a copy brings along. */
export const cleanToken = (typed: string): string => typed.replace(/\s+/g, "");
