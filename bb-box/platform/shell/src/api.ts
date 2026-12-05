// The platform's shell calls. Same origin, so the session cookie goes with every request.
import type { Appearance } from "./appearance.ts";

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
  /** How the person chose bb box to be drawn (appearance.ts). */
  appearance: Appearance;
}
export type SignUp = (
  | { signUp: "setup" }
  | { signUp: "needs-setup" }
  | { signUp: "invitation"; workspace: string }
  | { signUp: "closed" }
) & {
  /** Whether one may sign in, and up, with GitHub here. */
  github: boolean;
};
/** How a person signs in to their account (`GET /shell/ways-in`). */
export interface WaysIn {
  password: boolean;
  /** Their GitHub account, if one is connected. */
  github: { login: string | null } | null;
  /** Whether this server offers GitHub at all. */
  githubOffered: boolean;
}
export interface AppInfo {
  hasItems?: boolean;
  description?: string;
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
  /** `building`: its build is under way, and it goes live once built. */
  state: "ready" | "building" | "refused" | "gone";
  /**
   * Why it was refused: the platform's sentence, then what its backend printed; for one whose
   * build failed, the sentence alone (`build` has what it printed).
   */
  output?: string;
  /** For a version that was built: what its build printed, the last 64 KB of it. */
  build?: string;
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

/** Where an MCP client sends the person back to: a site, a program on their computer, an app. */
export interface Redirect {
  uri: string;
  kind: "https" | "loopback" | "app";
  /** The host of a site or a loopback address; the scheme (`cursor:`) of an app. */
  host: string;
}
/** Who an MCP client says it is: its name is its own word for it; its document's host is not. */
export interface ClientSaid {
  name?: string;
  /** For a client known by a document at an https address: that address's host. */
  documentHost?: string;
}
/** An MCP client asking for a grant, as the page that asks the person shows it. */
export interface Ask {
  client: ClientSaid;
  redirect: Redirect;
  expiresAt: number;
}
/** An MCP client a person approved, as Settings lists it. */
export interface ApprovedClient {
  id: string;
  client: ClientSaid;
  redirect: Redirect;
  member: { id: string; name: string };
  approvedAt: number;
  lastUsedAt: number | null;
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

/**
 * An upload answered as lines (http/shell.ts): `{ say }` as it happens, then `{ done }` or a
 * refusal (`{ status, error }`). A refusal before the archive was read is an ordinary answer.
 */
async function installAsLines(archive: File, heard: (line: string) => void) {
  const response = await fetch("/shell/apps", {
    method: "POST",
    headers: {
      "content-type": "application/gzip",
      accept: "application/x-ndjson",
    },
    // Sent as it is: the browser reads it from the disk as it goes, never into memory.
    body: archive,
  });
  if (
    !response.ok ||
    !(response.headers.get("content-type") ?? "").includes("x-ndjson") ||
    response.body === null
  ) {
    const data = await response.json().catch(() => ({}));
    const message =
      data?.error?.message ?? data?.message ?? "Something went wrong.";
    throw new CallFailed(response.status, message, data?.error ?? {});
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  let end: Record<string, any> | undefined;
  const line = (text: string) => {
    if (text.trim() === "") return;
    const said = JSON.parse(text) as Record<string, any>;
    if (typeof said["say"] === "string") heard(said["say"]);
    else end = said;
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    rest += value;
    for (let at = rest.indexOf("\n"); at !== -1; at = rest.indexOf("\n")) {
      line(rest.slice(0, at));
      rest = rest.slice(at + 1);
    }
  }
  line(rest);
  if (end?.["done"] !== undefined) return end["done"] as Done;
  throw new CallFailed(
    end?.["status"] ?? 500,
    end?.["error"]?.message ?? "The answer was cut off before it ended.",
    end?.["error"] ?? {},
  );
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
  /**
   * Starts a trip to GitHub, to sign in (or up, with the link the page was opened with) or to
   * connect GitHub to the account signed in: GitHub's page, to send the browser to.
   */
  github: (kind: "sign-in" | "link", link?: Link, back?: string) =>
    call<{ url: string }>(
      "POST",
      `/shell/auth/${kind}/github`,
      back === undefined ? undefined : { back },
      link ? { [`bb-${link.kind}`]: link.token } : {},
    ),
  waysIn: () => call<WaysIn>("GET", "/shell/ways-in"),
  disconnectGitHub: () =>
    call<Omit<WaysIn, "githubOffered">>("DELETE", "/shell/ways-in/github"),
  signOut: () => call("POST", "/shell/auth/sign-out", {}),
  me: () => call<Me>("GET", "/shell/me"),
  setAppearance: (appearance: Appearance) =>
    call<{ appearance: Appearance }>("POST", "/shell/appearance", {
      appearance,
    }),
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
  items: (id: string, signal: AbortSignal) =>
    call<{
      items: import("@bb-box/app-kit").WorkspaceItem[];
      summary?: string;
    }>(
      "POST",
      `/shell/items/${encodeURIComponent(id)}`,
      undefined,
      undefined,
      signal,
    ),
  /** Every app, with its versions and dependents: the owner's. */
  installed: () =>
    call<{ apps: InstalledApp[] }>("GET", "/shell/apps/installed"),
  /**
   * Installs a `.tgz`: a new app, or a new version of one, live. Asked for as lines, so that
   * each line the platform says while it builds (`heard`) is had as it comes.
   */
  install: (archive: File, heard: (line: string) => void) =>
    installAsLines(archive, heard),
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
  /** An MCP client's request for a grant, waiting on the page `/approve/<id>`. */
  ask: (id: string) =>
    call<Ask>("GET", `/shell/approvals/${encodeURIComponent(id)}`),
  /** The person's answer: where to send the browser back to the client. */
  answerAsk: (id: string, approve: boolean) =>
    call<{ url: string }>(
      "POST",
      `/shell/approvals/${encodeURIComponent(id)}`,
      { approve },
    ),
  /** The MCP clients approved: the owner's list has every member's. And the MCP address. */
  clients: () =>
    call<{ clients: ApprovedClient[]; mcp: string }>("GET", "/shell/clients"),
  endClient: (id: string) =>
    call("DELETE", `/shell/clients/${encodeURIComponent(id)}`),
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
