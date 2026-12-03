// A call the translator planned, made on Do Code's backend as the signed-in person: an
// operation by name, through the platform (host.ts).
/** One operation to call, by name, with its input. */
export type DoCodeCall = { op: string; input: Record<string, unknown> };
import type { Viewer } from "./viewer.ts";

/** A call the backend (or the platform for it) refused, with a sentence a person can read. */
export class CallError extends Error {
  readonly status: number;
  readonly op: string;
  /** The refusal's name, as the backend or the platform gave it (`NotFound`, `Forbidden`). */
  readonly code: string | undefined;
  constructor(op: string, status: number, message: string, code?: string) {
    super(message);
    this.op = op;
    this.status = status;
    this.code = code;
  }
}

/**
 * An operation Do Code's backend does not serve here (yet), refused by the page without asking:
 * not a refusal of the backend's, and not "gone" (a 404 would read as a thread that is not
 * there, or a pairing code that is not valid). Its status (501) and name (`NotServed`) are its
 * own; its words are the page's one sentence for it.
 */
export class NotServed extends CallError {
  constructor(op: string, message: string) {
    super(op, 501, message, "NotServed");
  }
}

/** Whether a call was refused because the backend does not serve it here. */
export const isNotServed = (error: unknown): boolean =>
  error instanceof CallError && error.code === "NotServed";

/**
 * A call that never had an answer from Do Code's backend: the platform could not be reached,
 * or the backend is not there or not running. Not a refusal: what made it may try again.
 */
export class Unreached extends Error {
  readonly op: string;
  constructor(op: string, message: string) {
    super(message);
    this.op = op;
  }
}

/**
 * A call that was never sent: it waited for a backend that was away, and what made it let go
 * first (the person left the thread it is about, or its signal was aborted). Not a refusal.
 */
export class GivenUp extends Error {
  readonly op: string;
  constructor(op: string) {
    super("Given up before Do Code's server was back.");
    this.op = op;
  }
}

/** A sentence for a refusal: the backend's own words when it gave some. */
export function sentenceOf(status: number, said: string | undefined): string {
  if (typeof said === "string" && said.trim() !== "") return said;
  if (status === 401) return "You are signed out. Sign in again.";
  if (status === 403) return "You may not do that in this thread.";
  if (status === 404) return "That thread is no longer there.";
  if (status === 409) return "That was already done, or something else changed first.";
  return `Do Code could not do that (status ${status}).`;
}

/**
 * Calls that land once however often they are sent: the backend takes a thread or a message
 * once by the `requestId` it was sent with. Such a call that did not get an answer is sent
 * again, a few times; any other is not, since it may have been done.
 */
const LANDS_ONCE = new Set(["threads.create", "threads.send"]);
/** How long to wait before each sending again: long enough, all told, for a server to restart. */
const RESEND_AFTER_MS = [500, 1_500, 4_000, 10_000];

const landsOnce = (call: DoCodeCall) =>
  LANDS_ONCE.has(call.op) && typeof (call.input as { requestId?: unknown }).requestId === "string";

/**
 * Make a call on Do Code's backend as the person. `keepalive` is accepted for the callers that
 * pass it (a command the person made): a frame's calls go through the platform as they are.
 */
export async function runCall(
  viewer: Viewer,
  call: DoCodeCall,
  _options: { keepalive?: boolean } = {},
): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await viewer.call(call.op, call.input);
    } catch (error) {
      // A call that was never answered may be sent again where it lands once by its id.
      const wait = RESEND_AFTER_MS[attempt];
      if (error instanceof CallError || !landsOnce(call) || wait === undefined) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}
