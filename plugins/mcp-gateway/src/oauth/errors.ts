import { UnauthorizedError } from "@modelcontextprotocol/client";

export type SignInNeed = "sign_in" | "more_access" | "organization";

export interface SignInSubject {
  id: string;
  slug: string;
  name: string;
}

export class NeedsSignInError extends UnauthorizedError {
  constructor(
    readonly connection: SignInSubject,
    readonly need: SignInNeed = "sign_in",
    readonly organization: string | null = null,
  ) {
    super(
      need === "more_access"
        ? `${connection.name} needs more access: sign in again in Settings → MCP connections`
        : need === "organization"
          ? `${connection.name} needs you to sign in to your organization${organization === null ? "" : ` (${organization})`}: Settings → MCP connections`
          : `${connection.name} needs you to sign in: Settings → MCP connections`,
    );
    this.name = "NeedsSignInError";
  }
}

export class OrganizationDeniedError extends UnauthorizedError {
  constructor(
    readonly connection: SignInSubject,
    readonly organization: string,
    reason: string,
  ) {
    super(
      `Your organization (${organization}) did not allow bb to use ${connection.name}: ${reason}`,
    );
    this.name = "OrganizationDeniedError";
  }
}

export class OrganizationNeededError extends Error {
  constructor(readonly organization: string | null) {
    super(
      organization === null
        ? "Set up the organization sign-in in Settings → MCP connections"
        : `Sign in to your organization (${organization}) in Settings → MCP connections`,
    );
    this.name = "OrganizationNeededError";
  }
}

export class OrganizationPolicyError extends Error {
  constructor(
    readonly organization: string,
    readonly reason: string,
  ) {
    super(reason);
    this.name = "OrganizationPolicyError";
  }
}

export class CredentialsRefusedError extends UnauthorizedError {
  constructor(
    readonly connection: SignInSubject,
    detail?: string,
  ) {
    super(
      detail ??
        `${connection.name} refused bb's client credentials: update them in Settings → MCP connections`,
    );
    this.name = "CredentialsRefusedError";
  }
}

export class MachineTokenError extends UnauthorizedError {
  constructor(
    readonly connection: SignInSubject,
    message: string,
  ) {
    super(message);
    this.name = "MachineTokenError";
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
  | "choose_server"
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

export interface ServerOption {
  url: string;
  label: string;
  organization?: boolean;
}

export class OrganizationTokenError extends UnauthorizedError {
  constructor(
    readonly connection: SignInSubject,
    message: string,
  ) {
    super(message);
    this.name = "OrganizationTokenError";
  }
}

export class ChooseServerError extends SignInError {
  constructor(
    message: string,
    readonly options: ServerOption[],
    readonly current: string | null,
    readonly previous: ServerOption | null,
    readonly resourceName: string | null,
  ) {
    super("choose_server", message);
    this.name = "ChooseServerError";
  }
}
