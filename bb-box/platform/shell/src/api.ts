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
/** One version of an app, as the owner's list of apps shows it (`GET /shell/apps/installed`). */
export interface VersionInfo {
  n: number;
  /**
   * `bb-box`: came with bb box. `upload`: an archive the owner (or an agent of theirs) installed.
   * `git`: a commit they pushed to `main` of the app's repository.
   */
  source: "bb-box" | "upload" | "git";
  /** For a version that was pushed: the commit's full hash. */
  commit?: string;
  /** The member who installed it, by id; null for one that came with bb box. */
  installedBy: string | null;
  installedAt: number;
  state: "ready" | "refused" | "gone";
  /** Why it was refused: the platform's sentence, then what its backend printed. */
  output?: string;
}
/** One app, as the owner's list of apps shows it. */
export interface InstalledApp {
  id: string;
  name: string;
  /** The live version's number; null once removed. */
  live: number | null;
  /** Why its live version is not running, when it could not be read at start. */
  problem?: string;
  comesWithBbBox: boolean;
  /** The apps removed with it. */
  dependents: string[];
  /** Newest first. */
  versions: VersionInfo[];
  /** Whether its data folder is there (kept after a removal). */
  dataKept?: boolean;
  /** Whether it may use every public API in the workspace (`"uses": ["*"]`). */
  usesEveryApi: boolean;
  /** Whether it has a git repository with a main (kept after a removal, and installed from). */
  repository?: boolean;
}
/** What a change to the apps did, in the platform's sentence. */
export interface Done {
  app: string;
  version: number | null;
  message: string;
}
export interface FrameToken {
  token: string;
  expiresAt: number;
  workspaces: unknown[];
}

/** A person's own token, as Settings lists it: never the token itself. */
export interface PersonalToken {
  id: string;
  /** What it is for, as its person named it. */
  name: string;
  member: { id: string; name: string };
  /** Milliseconds since 1970. */
  madeAt: number;
  /** When it was last used, to within an hour; null if never. */
  lastUsedAt: number | null;
  expiresAt: number;
}

/** A setup link (`/setup/<token>`) or an invitation link (`/join/<token>`). */
export interface Link {
  kind: "setup" | "invitation";
  token: string;
}

export class CallFailed extends Error {
  readonly status: number;
  /**
   * The refusal as the platform gave it: its `name` (`Conflict`, `NotLive`...) and what more it
   * said (`removes`, for a removal that named another list).
   */
  readonly refusal: Record<string, unknown>;
  constructor(
    status: number,
    message: string,
    refusal: Record<string, unknown> = {},
  ) {
    super(message);
    this.status = status;
    this.refusal = refusal;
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
  // A file is sent as it is: the browser reads it from the disk as it goes, never into memory.
  const file = body instanceof Blob;
  const response = await fetch(path, {
    method,
    signal,
    headers: {
      ...(body === undefined
        ? {}
        : { "content-type": file ? "application/gzip" : "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : file ? body : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      data?.error?.message ?? data?.message ?? "Something went wrong.";
    // A member removed from the workspace is told so once (the platform says it once).
    if (response.status === 401 && data?.error?.name === "Removed")
      notice = message;
    throw new CallFailed(response.status, message, data?.error ?? {});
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
  /** Every app, with its versions and dependents: the owner's. */
  installed: () =>
    call<{ apps: InstalledApp[] }>("GET", "/shell/apps/installed"),
  /** Installs a `.tgz`: a new app, or a new version of one, live. */
  install: (archive: File) => call<Done>("POST", "/shell/apps", archive),
  makeLive: (id: string, version: number) =>
    call<Done>("POST", `/shell/apps/${encodeURIComponent(id)}/live`, {
      version,
    }),
  installAgain: (id: string) =>
    call<Done>("POST", `/shell/apps/${encodeURIComponent(id)}/again`),
  /** Removes the app and exactly the apps named with it (its dependents). */
  removeApp: (id: string, along: string[]) =>
    call<Done>("DELETE", `/shell/apps/${encodeURIComponent(id)}`, {
      with: along,
    }),
  deleteData: (id: string) =>
    call<Done>("DELETE", `/shell/apps/${encodeURIComponent(id)}/data`),
  /** The tokens that hold now: the owner's list has every member's, a member's their own. */
  tokens: () => call<{ tokens: PersonalToken[] }>("GET", "/shell/tokens"),
  /** A new token of one's own: the only answer that has the token. */
  makeToken: (name: string, days: number) =>
    call<PersonalToken & { token: string }>("POST", "/shell/tokens", {
      name,
      days,
    }),
  endToken: (id: string) =>
    call("DELETE", `/shell/tokens/${encodeURIComponent(id)}`),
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
