// The platform's shell calls. Same origin, so the session cookie goes with every request.

export type Role = "owner" | "member";
export interface Person {
  id: string;
  name: string;
  email: string;
  role: Role;
}
export interface Me {
  me: Person;
  workspace: { id: string; name: string };
}
export type SignUp =
  | { signUp: "setup" }
  | { signUp: "needs-setup" }
  | { signUp: "invitation"; workspace: string }
  | { signUp: "closed" };
export interface AppInfo {
  id: string;
  name: string;
  /** Where to fetch the app's icon, an SVG file of the app's, when it has one. */
  icon?: string;
  /** The number of its live version: another one is other files, and its frame is loaded again. */
  version: number;
}
export interface FrameToken {
  token: string;
  expiresAt: number;
  workspaces: unknown[];
}

/** A setup link (`/setup/<token>`) or an invitation link (`/join/<token>`). */
export interface Link {
  kind: "setup" | "invitation";
  token: string;
}

export class CallFailed extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Why this page was signed out, when the platform said: shown once on the sign-in page. */
let notice: string | undefined;
export const signedOutNotice = () => notice;
export const clearSignedOutNotice = () => void (notice = undefined);

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  headers?: HeadersInit,
  signal?: AbortSignal,
) {
  const response = await fetch(path, {
    method,
    signal,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      data?.error?.message ?? data?.message ?? "Something went wrong.";
    // A member removed from the workspace is told so once (the platform says it once).
    if (response.status === 401 && data?.error?.name === "Removed")
      notice = message;
    throw new CallFailed(response.status, message);
  }
  return data as T;
}

export const api = {
  signUpState: (link: Link | undefined) =>
    call<SignUp>(
      "GET",
      `/shell/sign-up${link ? `?${link.kind}=${encodeURIComponent(link.token)}` : ""}`,
    ),
  signUp: (
    input: { name: string; email: string; password: string },
    link: Link | undefined,
  ) =>
    call(
      "POST",
      "/shell/auth/sign-up/email",
      input,
      link ? { [`bb-${link.kind}`]: link.token } : {},
    ),
  signIn: (input: { email: string; password: string }) =>
    call("POST", "/shell/auth/sign-in/email", input),
  signOut: () => call("POST", "/shell/auth/sign-out", {}),
  me: () => call<Me>("GET", "/shell/me"),
  /**
   * Everyone in the workspace. Given `after` (the version an earlier answer named), the answer
   * waits up to 25 seconds for the list to be another than that one.
   */
  members: (after?: string, signal?: AbortSignal) =>
    call<{ members: Person[]; version: string }>(
      "GET",
      `/shell/members${after === undefined ? "" : `?after=${encodeURIComponent(after)}&wait=25`}`,
      undefined,
      undefined,
      signal,
    ),
  invite: () =>
    call<{ token: string; path: string }>("POST", "/shell/invitations"),
  remove: (id: string) =>
    call("DELETE", `/shell/members/${encodeURIComponent(id)}`),
  /**
   * The apps with a frontend. Given `after` (the version an earlier answer named), the answer
   * waits up to 25 seconds for the list to be another than that one.
   */
  apps: (after?: string, signal?: AbortSignal) =>
    call<{ apps: AppInfo[]; version: string }>(
      "GET",
      `/shell/apps${after === undefined ? "" : `?after=${encodeURIComponent(after)}&wait=25`}`,
      undefined,
      undefined,
      signal,
    ),
  /** Given up on after ten seconds, as a platform that cannot be reached is. */
  frameToken: (app: string) =>
    call<FrameToken>(
      "POST",
      "/shell/token",
      { app },
      undefined,
      AbortSignal.timeout(10_000),
    ),
};
