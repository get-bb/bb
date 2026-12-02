import { Data } from "effect";

/**
 * A refusal a person can be shown, answered as `{ error: { name, message, from: "platform" } }`
 * with the names and statuses of docs/protocol/2-calls.md.
 */
export class Refused extends Data.TaggedError("Refused")<{
  readonly status: number;
  readonly name: string;
  readonly message: string;
}> {}

export const unauthenticated = (message = "Sign in first.") =>
  new Refused({ status: 401, name: "Unauthenticated", message });
export const forbidden = (message: string) =>
  new Refused({ status: 403, name: "Forbidden", message });
export const notFound = (message: string) =>
  new Refused({ status: 404, name: "NotFound", message });
export const invalidInput = (message: string) =>
  new Refused({ status: 400, name: "InvalidInput", message });
export const unknownWorkspace = (message: string) =>
  new Refused({ status: 404, name: "UnknownWorkspace", message });
export const unknownOperation = (message: string) =>
  new Refused({ status: 404, name: "UnknownOperation", message });
export const backendUnavailable = (message: string) =>
  new Refused({ status: 502, name: "BackendUnavailable", message });
export const backendFailed = (message: string) =>
  new Refused({ status: 502, name: "BackendFailed", message });
