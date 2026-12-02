/**
 * The platform's settings, read once at start from the command line and the environment.
 *
 * - data directory: `BB_NEXT_DATA`, default `~/.bb-next`
 * - port: `--port <n>`, else `PORT`, default 4500; it always listens on 127.0.0.1
 * - public address: `BB_NEXT_URL`, default `http://127.0.0.1:<port>`; the `iss` of every token
 * - more host names it answers to: `BB_NEXT_HOSTS`, comma-separated (a tailnet name, say)
 * - apps directory: `BB_NEXT_APPS`, default the `apps/` folder of this workspace
 * - for tests only: `BB_NEXT_FRAME_TOKEN_SECONDS`, how long a frame token lives (default 300)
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
  /** The shell's built files (`shell/dist`). */
  readonly shellDir: string;
  /** How long a frame token lives: five minutes, shorter only in tests. */
  readonly frameTokenSeconds: number;
}

export class Settings extends Context.Service<Settings, SettingsShape>()("bb-next/Settings") {
  static readonly layer = (settings: SettingsShape) => Layer.succeed(Settings)(settings);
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
    const value = given === "--port" ? argv[++i] : given.slice("--port=".length);
    if (value === undefined || value === "") {
      throw new Error("--port needs a number, as in --port 4500.");
    }
    portText = value;
  }
  const port = portText === undefined || portText === "" ? 4500 : Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`The port must be a number from 1 to 65535, not "${portText}".`);
  }
  const tokenText = env["BB_NEXT_FRAME_TOKEN_SECONDS"];
  if (tokenText && !(Number.isInteger(Number(tokenText)) && Number(tokenText) > 0)) {
    throw new Error(`BB_NEXT_FRAME_TOKEN_SECONDS must be a whole number of seconds.`);
  }
  const loopbackUrl = `http://127.0.0.1:${port}`;
  const publicUrl = parseUrl(env["BB_NEXT_URL"] || loopbackUrl);
  return {
    dataDir: env["BB_NEXT_DATA"] || join(homedir(), ".bb-next"),
    host: "127.0.0.1",
    port,
    publicUrl,
    loopbackUrl,
    extraHosts: (env["BB_NEXT_HOSTS"] ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name !== ""),
    appsDir: env["BB_NEXT_APPS"] || fileURLToPath(new URL("../../apps", import.meta.url)),
    shellDir: fileURLToPath(new URL("../shell/dist", import.meta.url)),
    frameTokenSeconds: Number(env["BB_NEXT_FRAME_TOKEN_SECONDS"] || 300),
  };
};

const parseUrl = (text: string) => {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`BB_NEXT_URL must be an address like https://bb.example.com, not "${text}".`);
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.pathname !== "/") {
    throw new Error(`BB_NEXT_URL must be an http or https address with no path, not "${text}".`);
  }
  return url.origin;
};

/**
 * The origin a browser on this `Host` must send to act as the shell, or undefined when the
 * platform does not answer to that host at all. Loopback names are plain http on the platform's
 * port; the public host and the extra names take the public address's scheme.
 */
export const originFor = (settings: SettingsShape, host: string | undefined) => {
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
    if (name === extra || name === `${extra}:${settings.port}`) return `${scheme}//${name}`;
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
