import { UnauthorizedError } from "@modelcontextprotocol/client";

export type SignInNeed = "sign_in" | "more_access";

export class NeedsSignInError extends UnauthorizedError {
  constructor(
    readonly connectionName: string,
    readonly need: SignInNeed = "sign_in",
  ) {
    super(
      need === "more_access"
        ? `${connectionName} needs more access: sign in again in Settings → MCP connections`
        : `${connectionName} needs you to sign in: Settings → MCP connections`,
    );
    this.name = "NeedsSignInError";
  }
}

export type SignInFailure =
  | "not_offered"
  | "unsafe_server"
  | "needs_client"
  | "client_mismatch"
  | "registration_refused"
  | "bad_input"
  | "bad_origin"
  | "bad_callback"
  | "issuer_mismatch"
  | "denied"
  | "exchange_failed"
  | "failed";

export class SignInError extends Error {
  connectionId: string | null = null;

  constructor(
    readonly code: SignInFailure,
    message: string,
  ) {
    super(message);
    this.name = "SignInError";
  }
}
