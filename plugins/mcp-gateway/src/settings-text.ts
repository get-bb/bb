function parse(address: string): URL | null {
  try {
    return new URL(address.trim());
  } catch {
    return null;
  }
}

export function serverLabel(address: string): string {
  const url = parse(address);
  if (url === null) return address;
  const path = url.pathname.replace(/\/+$/u, "");
  return `${url.origin}${path}`;
}

export function addressLabel(address: string): string {
  const url = parse(address);
  if (url === null) return address;
  const path = url.pathname === "/" ? "" : url.pathname;
  return `${url.host}${path}`;
}

const GENERIC_LABELS = new Set(["mcp", "api", "www", "app", "server"]);

export function nameFromAddress(address: string): string {
  const url = parse(address);
  if (url === null) return "";
  const { hostname } = url;
  if (
    hostname === "localhost" ||
    /^[\d.]+$/u.test(hostname) ||
    hostname.includes(":")
  ) {
    return url.port === "" ? hostname : `${hostname}:${url.port}`;
  }
  const labels = hostname.split(".");
  const meaningful = labels
    .slice(0, -1)
    .filter((label) => !GENERIC_LABELS.has(label));
  const picked = meaningful.at(-1) ?? labels[0] ?? hostname;
  return picked.charAt(0).toUpperCase() + picked.slice(1);
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export function signInCallbackOrigin(origin: string): string | undefined {
  const url = parse(origin);
  if (url === null) return undefined;
  if (url.protocol === "https:") return url.origin;
  if (
    url.protocol === "http:" &&
    (LOOPBACK_HOSTS.has(url.hostname) || url.hostname.endsWith(".localhost"))
  ) {
    return url.origin;
  }
  return undefined;
}

export function pastedCallbackUrl(value: string): string | null {
  const trimmed = value.trim();
  const url = parse(trimmed);
  if (url === null || (url.protocol !== "http:" && url.protocol !== "https:")) {
    return null;
  }
  return trimmed;
}

export interface SignInSummary {
  issuer: string;
  renews: boolean;
  expiresAt: number | null;
  needsMoreAccess: boolean;
  organization?: boolean;
}

export function signInLabel(
  signIn: SignInSummary | null,
  needsSignIn: boolean,
  ended = false,
  at: string | null = null,
  now: number = Date.now(),
): string {
  const label = signInLabelWithout(signIn, needsSignIn, ended, now);
  return at === null || signIn === null || !label.startsWith("Signed in")
    ? label
    : `Signed in at ${at}${label.slice("Signed in".length)}`;
}

function signInLabelWithout(
  signIn: SignInSummary | null,
  needsSignIn: boolean,
  ended: boolean,
  now: number,
): string {
  if (signIn === null) {
    if (ended) return "The sign-in ended. Sign in again.";
    return needsSignIn
      ? "bb signs in and keeps the token. Agents never see it."
      : "Not signed in";
  }
  if (needsSignIn) return "The sign-in ended. Sign in again.";
  if (signIn.needsMoreAccess) return "Signed in · a tool needs more access";
  if (signIn.organization === true)
    return signIn.renews
      ? "Signed in through your organization · renews by itself"
      : "Signed in through your organization · sign in to it again";
  if (signIn.renews) return "Signed in · renews by itself";
  if (signIn.expiresAt === null) return "Signed in";
  if (signIn.expiresAt <= now) return "The sign-in ended. Sign in again.";
  const time = new Date(signIn.expiresAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return `Signed in · until ${time}`;
}

export function reasonSentence(reason: string | null): string {
  const said = reason?.trim() ?? "";
  if (said === "") return "";
  return /[.!?…]["'”’)\]]*$/u.test(said) ? said : `${said}.`;
}

export function signInEndedText(endedAt: number): string {
  const time = new Date(endedAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return `The sign-in ended on ${time}. Sign in again.`;
}

export interface MachineSummary {
  clientId: string;
  kind: "secret" | "key";
  setAt: number;
  refusedAt?: number | null;
  hasToken?: boolean;
}

export type MachineSetupState = "signed_in" | "refused" | "no_token" | "failed";

export function machineSetupProblem(
  name: string,
  result: { state: MachineSetupState; error: string | null },
): string | null {
  const said = result.error ?? "no answer";
  switch (result.state) {
    case "signed_in":
      return null;
    case "refused":
      return `Stored, but ${name} did not accept them: ${said}`;
    case "no_token":
      return `Stored, but ${result.error ?? "bb has no token yet. bb will try again on the next call."}`;
    case "failed":
      return `Stored, and bb got a token, but ${name} did not answer: ${said}`;
  }
}

function when(at: number): string {
  return new Date(at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function machineLabel(machine: MachineSummary): string {
  const noToken =
    machine.hasToken === false && (machine.refusedAt ?? null) === null
      ? " · no token yet"
      : "";
  return `As bb (client ${machine.clientId}) · ${machine.kind === "key" ? "private key" : "client secret"} stored ${when(machine.setAt)}${noToken}`;
}

export function credentialsRefusedText(refusedAt: number): string {
  return `The server refused bb's client credentials on ${when(refusedAt)}. Enter new ones.`;
}

export interface SignInEvent {
  connectionId: string;
  outcome: "signed_in" | "signed_out" | "failed" | "ended";
  message: string | null;
}

export function signInEvent(payload: unknown): SignInEvent | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("connectionId" in payload) || !("outcome" in payload)) return null;
  const { connectionId, outcome } = payload;
  if (typeof connectionId !== "string") return null;
  if (
    outcome !== "signed_in" &&
    outcome !== "signed_out" &&
    outcome !== "failed" &&
    outcome !== "ended"
  )
    return null;
  const message =
    "message" in payload && typeof payload.message === "string"
      ? payload.message
      : null;
  return { connectionId, outcome, message };
}
