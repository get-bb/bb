/**
 * What Machines is told when the platform starts it (docs/protocol/2-calls.md, hop 2), and its
 * settings of its own, `BB_MACHINES_SERVER_COMPUTER`, `BB_MACHINES_PAIR_PAGE` and
 * `BB_MACHINES_SERVER_DAEMON`. The platform gives an app every variable of its environment named
 * for it (`BB_MACHINES_...`), in the packaged install too.
 */
import { Context, Layer } from "effect";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface SettingsShape {
  readonly dataDir: string;
  /** This app's id (`machines`). */
  readonly app: string;
  /** Where a daemon reaches Machines' open routes from anywhere: `BB_OPEN_URL`. */
  readonly openUrl: string;
  /** The same routes on this computer's loopback address, for the server's own daemon. */
  readonly localOpenUrl: string;
  /**
   * The page a person opens to confirm a computer's pairing code, with `?code=` after it: the
   * address the daemon prints (`BB_MACHINES_PAIR_PAGE`, a path under `BB_PUBLIC_URL`; by default
   * Machines' own, `/a/machines/pair`).
   */
  readonly pairPage: string;
  /** The daemon's bundle: beside the app where it was packaged, else as `@bb-box/agents-daemon`'s build made it. */
  readonly daemonBundle: string;
  /**
   * What the server's own computer runs as its daemon, a script run with Node: the daemon bundle,
   * unless `BB_MACHINES_SERVER_DAEMON` names another (a test's, which holds it back a while).
   */
  readonly serverDaemon: string;
  /**
   * Whether the computer bb box runs on is one of the machines: `BB_MACHINES_SERVER_COMPUTER`, 1
   * (the default) or 0. At 0 nothing is enrolled for it and no daemon is started; a record made
   * before is kept, and nothing runs there (`server-computer.ts`).
   */
  readonly serverComputer: boolean;
}

const env = (name: string) => {
  const value = process.env[name];
  if (value === undefined || value === "")
    throw new Error(`${name} is not set; the platform sets it.`);
  return value;
};

const daemonBundle = () =>
  existsSync(join(process.cwd(), "daemon.cjs"))
    ? join(process.cwd(), "daemon.cjs")
    : join(
        dirname(
          fileURLToPath(
            import.meta.resolve("@bb-box/agents-daemon/package.json"),
          ),
        ),
        "dist",
        "daemon.cjs",
      );

/** `BB_MACHINES_SERVER_COMPUTER`: anything but 1, 0 or unset is refused, never taken as on. */
const serverComputer = () => {
  const value = process.env["BB_MACHINES_SERVER_COMPUTER"] ?? "";
  if (!["", "0", "1"].includes(value)) {
    throw new Error(
      `BB_MACHINES_SERVER_COMPUTER must be 1 (the computer bb box runs on is one of the machines, and its owner's threads run commands there) or 0 (it is not, and nothing runs there), not "${value}".`,
    );
  }
  return value !== "0";
};

export const readSettings = (): SettingsShape => ({
  dataDir: env("BB_DATA_DIR"),
  app: env("BB_APP"),
  openUrl: env("BB_OPEN_URL").replace(/\/+$/, ""),
  localOpenUrl: `${env("BB_PLATFORM_URL").replace(/\/+$/, "")}/open/${env("BB_APP")}`,
  pairPage: `${env("BB_PUBLIC_URL").replace(/\/+$/, "")}${process.env["BB_MACHINES_PAIR_PAGE"] || "/a/machines/pair"}`,
  daemonBundle: daemonBundle(),
  serverDaemon: process.env["BB_MACHINES_SERVER_DAEMON"] || daemonBundle(),
  serverComputer: serverComputer(),
});

export class Settings extends Context.Service<Settings, SettingsShape>()(
  "machines/Settings",
) {
  static readonly layer = (settings: SettingsShape) =>
    Layer.succeed(Settings)(settings);
}
