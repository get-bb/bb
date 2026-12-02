import { Data } from "effect";

/** A refusal the shell can show a person. Answered as `{ error: { name, message, from } }`. */
export class Refused extends Data.TaggedError("Refused")<{
  readonly status: number;
  readonly name: "Unauthenticated" | "Forbidden" | "NotFound" | "InvalidInput";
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
