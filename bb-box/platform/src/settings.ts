/**
 * The platform's settings, read once at start from the command line and the environment.
 *
 * - data directory: `BB_BOX_DATA`, default `~/.bb-box`
 * - port: `--port <n>`, else `PORT`, default 4500; it always listens on 127.0.0.1
 * - public address: `BB_BOX_URL`, default `http://127.0.0.1:<port>`; the `iss` of every token
 * - more host names it answers to: `BB_BOX_HOSTS`, comma-separated (a tailnet name, say)
 * - apps directory: `BB_BOX_APPS`, default the `apps/` folder of this workspace
 * - a proxy in front: `BB_BOX_TRUST_PROXY=1` when every request comes through a proxy on this
 *   machine that puts the caller's address last in `X-Forwarded-For` (`tailscale serve` does);
 *   open routes then count requests by that address, not the proxy's
 * - open routes' limit per remote address: `BB_BOX_OPEN_PER_ADDRESS`, how many requests and
 *   WebSockets one address may hold open at once, from 1 to 256 (default 50)
 * - how long an app's build may take, in all: `BB_BOX_BUILD_SECONDS`, default 600 (ten minutes)
 * - sign-in with GitHub: `BB_BOX_GITHUB_CLIENT_ID` and `BB_BOX_GITHUB_CLIENT_SECRET`, both or
 *   neither, of a GitHub OAuth app whose callback is `<public address>/shell/auth/callback/github`
 * - for tests only: `BB_BOX_FRAME_TOKEN_SECONDS`, how long a frame token lives (default 300), and
 *   `BB_BOX_AGENT_TOKEN_SECONDS`, how long a token that acts as a person lives (default 3600), and
 *   `BB_BOX_PERSONAL_TOKEN_SECONDS`, how long a person's own token lives, whatever life was picked,
 *   `BB_BOX_MCP_ACCESS_SECONDS`, how long an access token an MCP client is given lives (default
 *   3600), `BB_BOX_MCP_CODE_SECONDS`, how long the code it is sent back with does (default 60),
 *   and `BB_BOX_MCP_REFRESH_GRACE_SECONDS`, for how long a refresh token just turned in is taken
 *   again (default 30; 0 for never)
 */
import { Context, Layer } from "effect";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface SettingsShape {
  readonly dataDir: string;
  readonly host: string;
  readonly port: number;
  /** The platform's public address, without a trailing slash. */
  readonly publicUrl: string;
  /** The address backends reach the platform at. */
  readonly loopbackUrl: string;
  /** Extra `Host` values the platform answers to, beside the loopback names and `publicUrl`'s. */
  readonly extraHosts: ReadonlyArray<string>;
  readonly appsDir: string;
  /** Whether the last `X-Forwarded-For` entry of a request from this machine is the caller's. */
  readonly trustProxy: boolean;
  /** The shell's built files (`shell/dist`). */
  readonly shellDir: string;
  /**
   * The built starter (`packages/starter/dist`): `starter.tgz` and `guide.md`, which the
   * platform's own API serves (box/box.ts).
   */
  readonly starterDir: string;
  /** How long a frame token lives: five minutes, shorter only in tests. */
  readonly frameTokenSeconds: number;
  /** How long a token that acts as a person lives (tokens.ts): an hour, shorter only in tests. */
  readonly agentTokenSeconds: number;
  /**
   * How long a person's own token lives (personal-tokens.ts), in place of the days picked: only
   * in tests; otherwise undefined.
   */
  readonly personalTokenSeconds: number | undefined;
  /**
   * How long an access token an MCP client is given lives (oauth.ts): an hour, shorter only in
   * tests.
   */
  readonly mcpAccessSeconds: number;
  /** How long the code an MCP client is sent back with lives: a minute, shorter only in tests. */
  readonly mcpCodeSeconds: number;
  /**
   * For how long after a refresh token was turned in it is taken again, and given a pair again
   * (oauth.ts): half a minute, for a client whose answer was lost or that asks from two processes
   * at once. After it, a second use ends the grant. 0: a second use always ends it.
   */
  readonly mcpRefreshGraceSeconds: number;
  /**
   * Where a client's metadata document is fetched from instead of its own address (oauth.ts,
   * client-metadata.ts): set only by the tests' entry point, never from the environment.
   */
  readonly clientMetadataStandIn?: string | undefined;
  /** How many open-route requests and WebSockets one remote address may hold open at once. */
  readonly openPerAddress: number;
  /**
   * How long a request to an open route that takes more than 1 MB has, in all, until the backend
   * has its body and has begun to answer: ten minutes, shorter only in tests.
   */
  readonly largeBodyMs: number;
  /** How long a backend has to begin its answer to an open request that has all come. */
  readonly openAnswerMs: number;
  /** No production switch: a smaller deadline is supplied only by the test launcher. */
  readonly bodyMs: number;
  readonly publishIdleMs: number;
  /**
   * How long a new version's backend has to answer `GET /bb/health` before it is refused and the
   * version before it runs again (docs/installing-apps.md, "Going live"): 30 seconds, as at
   * any start, shorter only in tests.
   */
  readonly goLiveMs: number;
  /**
   * How long the whole build of a version may take (docs/installing-apps.md, "Builds"), every
   * command of it together: ten minutes unless `BB_BOX_BUILD_SECONDS` says otherwise.
   */
  readonly buildMs: number;
  /** The GitHub OAuth app people sign in with, when both of its settings are given. */
  readonly github: GitHubApp | undefined;
}

export interface GitHubApp {
  readonly clientId: string;
  readonly clientSecret: string;
}

/** `openPerAddress` unless `BB_BOX_OPEN_PER_ADDRESS` says otherwise. */
export const defaultOpenPerAddress = 50;
/** Open routes' limit across every address: no one address may be given more. */
export const maxOpenTotal = 256;

export class Settings extends Context.Service<Settings, SettingsShape>()(
  "bb-box/Settings",
) {
  static readonly layer = (settings: SettingsShape) =>
    Layer.succeed(Settings)(settings);
}

export const readSettings = (
  argv: ReadonlyArray<string>,
  env: Record<string, string | undefined>,
): SettingsShape => {
  // `--port <n>` or `--port=<n>`; the last one given counts.
  let portText = env["PORT"];
  for (let i = 0; i < argv.length; i++) {
    const given = argv[i]!;
    if (given !== "--port" && !given.startsWith("--port=")) continue;
    const value =
      given === "--port" ? argv[++i] : given.slice("--port=".length);
    if (value === undefined || value === "") {
      throw new Error("--port needs a number, as in --port 4500.");
    }
    portText = value;
  }
  const port =
    portText === undefined || portText === "" ? 4500 : Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `The port must be a number from 1 to 65535, not "${portText}".`,
    );
  }
  const tokenText = env["BB_BOX_FRAME_TOKEN_SECONDS"];
  if (
    tokenText &&
    !(Number.isInteger(Number(tokenText)) && Number(tokenText) > 0)
  ) {
    throw new Error(
      `BB_BOX_FRAME_TOKEN_SECONDS must be a whole number of seconds.`,
    );
  }
  const agentText = env["BB_BOX_AGENT_TOKEN_SECONDS"];
  if (
    agentText &&
    !(Number.isInteger(Number(agentText)) && Number(agentText) > 0)
  ) {
    throw new Error(
      `BB_BOX_AGENT_TOKEN_SECONDS must be a whole number of seconds.`,
    );
  }
  const personalText = env["BB_BOX_PERSONAL_TOKEN_SECONDS"];
  if (
    personalText &&
    !(Number.isInteger(Number(personalText)) && Number(personalText) > 0)
  ) {
    throw new Error(
      `BB_BOX_PERSONAL_TOKEN_SECONDS must be a whole number of seconds.`,
    );
  }
  const mcpAccessText = env["BB_BOX_MCP_ACCESS_SECONDS"];
  if (
    mcpAccessText &&
    !(Number.isInteger(Number(mcpAccessText)) && Number(mcpAccessText) > 0)
  ) {
    throw new Error(
      `BB_BOX_MCP_ACCESS_SECONDS must be a whole number of seconds.`,
    );
  }
  const mcpCodeText = env["BB_BOX_MCP_CODE_SECONDS"];
  if (
    mcpCodeText &&
    !(Number.isInteger(Number(mcpCodeText)) && Number(mcpCodeText) > 0)
  ) {
    throw new Error(
      `BB_BOX_MCP_CODE_SECONDS must be a whole number of seconds.`,
    );
  }
  const mcpGraceText = env["BB_BOX_MCP_REFRESH_GRACE_SECONDS"];
  if (
    mcpGraceText &&
    !(Number.isInteger(Number(mcpGraceText)) && Number(mcpGraceText) >= 0)
  ) {
    throw new Error(
      `BB_BOX_MCP_REFRESH_GRACE_SECONDS must be a whole number of seconds, 0 or more.`,
    );
  }
  const largeText = env["BB_BOX_LARGE_BODY_SECONDS"];
  if (
    largeText &&
    !(Number.isInteger(Number(largeText)) && Number(largeText) > 0)
  ) {
    throw new Error(
      `BB_BOX_LARGE_BODY_SECONDS must be a whole number of seconds.`,
    );
  }
  const buildText = env["BB_BOX_BUILD_SECONDS"];
  if (
    buildText &&
    !(Number.isInteger(Number(buildText)) && Number(buildText) > 0)
  ) {
    throw new Error(
      `BB_BOX_BUILD_SECONDS must be a whole number of seconds: how long an app's build may take.`,
    );
  }
  const trust = env["BB_BOX_TRUST_PROXY"] ?? "";
  if (!["", "0", "1"].includes(trust)) {
    throw new Error(
      `BB_BOX_TRUST_PROXY must be 1 (a proxy on this machine is in front, and puts the caller's address last in X-Forwarded-For) or 0, not "${trust}".`,
    );
  }
  const perAddressText =
    env["BB_BOX_OPEN_PER_ADDRESS"] || String(defaultOpenPerAddress);
  const openPerAddress = Number(perAddressText);
  if (
    !Number.isInteger(openPerAddress) ||
    openPerAddress < 1 ||
    openPerAddress > maxOpenTotal
  ) {
    throw new Error(
      `BB_BOX_OPEN_PER_ADDRESS must be a whole number from 1 to ${maxOpenTotal}, not "${perAddressText}".`,
    );
  }
  const clientId = env["BB_BOX_GITHUB_CLIENT_ID"] ?? "";
  const clientSecret = env["BB_BOX_GITHUB_CLIENT_SECRET"] ?? "";
  if ((clientId === "") !== (clientSecret === "")) {
    throw new Error(
      `Sign-in with GitHub needs both BB_BOX_GITHUB_CLIENT_ID and BB_BOX_GITHUB_CLIENT_SECRET, from the same GitHub OAuth app; only ${clientId === "" ? "the secret" : "the client id"} is set.`,
    );
  }
  const loopbackUrl = `http://127.0.0.1:${port}`;
  const publicUrl = parseUrl(env["BB_BOX_URL"] || loopbackUrl);
  return {
    dataDir: env["BB_BOX_DATA"] || join(homedir(), ".bb-box"),
    host: "127.0.0.1",
    port,
    publicUrl,
    loopbackUrl,
    extraHosts: (env["BB_BOX_HOSTS"] ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name !== ""),
    appsDir:
      env["BB_BOX_APPS"] ||
      fileURLToPath(new URL("../../apps", import.meta.url)),
    trustProxy: trust === "1",
    shellDir: fileURLToPath(new URL("../shell/dist", import.meta.url)),
    starterDir: fileURLToPath(
      new URL("../../packages/starter/dist", import.meta.url),
    ),
    frameTokenSeconds: Number(env["BB_BOX_FRAME_TOKEN_SECONDS"] || 300),
    agentTokenSeconds: Number(agentText || 3600),
    personalTokenSeconds: personalText ? Number(personalText) : undefined,
    mcpAccessSeconds: Number(mcpAccessText || 3600),
    mcpCodeSeconds: Number(mcpCodeText || 60),
    mcpRefreshGraceSeconds: Number(mcpGraceText || 30),
    openPerAddress,
    largeBodyMs: Number(largeText || 600) * 1000,
    openAnswerMs: 60_000,
    bodyMs: 30_000,
    publishIdleMs: 30_000,
    goLiveMs: 30_000,
    buildMs: Number(buildText || 600) * 1000,
    github: clientId === "" ? undefined : { clientId, clientSecret },
  };
};

const parseUrl = (text: string) => {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(
      `BB_BOX_URL must be an address like https://bb.example.com, not "${text}".`,
    );
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.pathname !== "/"
  ) {
    throw new Error(
      `BB_BOX_URL must be an http or https address with no path, not "${text}".`,
    );
  }
  return url.origin;
};

/**
 * The origin a browser on this `Host` must send to act as the shell, or undefined when the
 * platform does not answer to that host at all. Loopback names are plain http on the platform's
 * port; the public host and the extra names take the public address's scheme.
 */
export const originFor = (
  settings: SettingsShape,
  host: string | undefined,
) => {
  if (host === undefined) return undefined;
  const name = host.toLowerCase();
  const loopback = [
    `127.0.0.1:${settings.port}`,
    `localhost:${settings.port}`,
    `[::1]:${settings.port}`,
  ];
  if (loopback.includes(name)) return `http://${name}`;
  const pub = new URL(settings.publicUrl);
  const scheme = pub.protocol;
  if (name === pub.host) return `${scheme}//${name}`;
  for (const extra of settings.extraHosts) {
    if (name === extra || name === `${extra}:${settings.port}`)
      return `${scheme}//${name}`;
  }
  return undefined;
};

/** Every origin the shell may be loaded from. */
export const shellOrigins = (settings: SettingsShape) => {
  const scheme = new URL(settings.publicUrl).protocol;
  return [
    `http://127.0.0.1:${settings.port}`,
    `http://localhost:${settings.port}`,
    `http://[::1]:${settings.port}`,
    settings.publicUrl,
    ...settings.extraHosts.flatMap((name) => [
      `${scheme}//${name}`,
      `${scheme}//${name}:${settings.port}`,
    ]),
  ];
};

/**
 * A line to print at start when the public address is plain http on a name that is not
 * loopback: browsers treat such a page as not a secure context, so some of what a frame may do
 * is held back there (docs/protocol/4-frames.md), and sign-in travels unencrypted.
 */
export const insecureAddressWarning = (settings: SettingsShape) => {
  const url = new URL(settings.publicUrl);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const loopback =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    /^127\.\d+\.\d+\.\d+$/.test(host);
  return url.protocol === "http:" && !loopback
    ? `Warning: ${settings.publicUrl} is plain http on a name that is not this computer's, so browsers do not treat it as secure: passwords travel unencrypted, and a tab an app opens stays in the app's sandbox. Put https in front (tailscale serve does) and set BB_BOX_URL to that address.\n`
    : "";
};
