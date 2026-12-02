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

async function call<T>(method: string, path: string, body?: unknown, headers?: HeadersInit) {
  const response = await fetch(path, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data?.error?.message ?? data?.message ?? "Something went wrong.";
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
  signUp: (input: { name: string; email: string; password: string }, link: Link | undefined) =>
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
  members: () => call<{ members: Person[] }>("GET", "/shell/members"),
  invite: () => call<{ token: string; path: string }>("POST", "/shell/invitations"),
  remove: (id: string) => call("DELETE", `/shell/members/${encodeURIComponent(id)}`),
  apps: () => call<{ apps: AppInfo[] }>("GET", "/shell/apps"),
  frameToken: (app: string) => call<FrameToken>("POST", "/shell/token", { app }),
};
