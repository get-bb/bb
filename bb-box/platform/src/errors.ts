import { Data } from "effect";

/**
 * A refusal a person can be shown, answered as `{ error: { name, message, from: "platform" } }`
 * with the names and statuses of docs/protocol/2-calls.md.
 */
export class Refused extends Data.TaggedError("Refused")<{
  readonly status: number;
  readonly name: string;
  readonly message: string;
  /** More for the caller, beside the name and the sentence (the apps a removal takes, say). */
  readonly details?: Record<string, unknown>;
}> {}

/**
 * Something in the data directory the platform cannot start with. Its message is one sentence
 * naming the file and what to do; it is printed alone, without a stack, and the exit code is 1.
 */
export class CannotStart extends Error {}

export const unauthenticated = (message = "Sign in first.") =>
  new Refused({ status: 401, name: "Unauthenticated", message });
/** A request from a session that ended because its member was removed (asked once). */
export const removed = (workspace: string) =>
  new Refused({
    status: 401,
    name: "Removed",
    message: `You were removed from ${workspace}.`,
  });
export const forbidden = (message: string) =>
  new Refused({ status: 403, name: "Forbidden", message });
/** A backend named a member (`BB-Member`) who is not in the workspace, or is being removed. */
export const unknownMember = (message: string) =>
  new Refused({ status: 404, name: "UnknownMember", message });
export const notFound = (message: string) =>
  new Refused({ status: 404, name: "NotFound", message });
export const invalidInput = (message: string) =>
  new Refused({ status: 400, name: "InvalidInput", message });
export const unknownWorkspace = (message: string) =>
  new Refused({ status: 404, name: "UnknownWorkspace", message });
export const unknownOperation = (message: string) =>
  new Refused({ status: 404, name: "UnknownOperation", message });
export const tooManyCalls = (message: string) =>
  new Refused({ status: 429, name: "TooManyCalls", message });
/**
 * The platform has begun to stop: from then until its backends have ended, every request is
 * answered so (app-kit's `PlatformStopping`).
 */
export const platformStopping = () =>
  new Refused({
    status: 503,
    name: "Unavailable",
    message: "The platform is stopping.",
  });
export const backendUnavailable = (message: string) =>
  new Refused({ status: 502, name: "BackendUnavailable", message });
export const backendFailed = (message: string) =>
  new Refused({ status: 502, name: "BackendFailed", message });
