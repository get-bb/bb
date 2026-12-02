/**
 * The platform's settings, read once at start from the command line and the environment.
 *
 * - data directory: `BB_NEXT_DATA`, default `~/.bb-next`
 * - port: `--port <n>`, else `PORT`, default 4500
 * - it always listens on 127.0.0.1
 */
import { Context, Layer } from "effect";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface SettingsShape {
  readonly dataDir: string;
  readonly host: string;
  readonly port: number;
  /** The shell's built files (`shell/dist`). */
  readonly shellDir: string;
}

export class Settings extends Context.Service<Settings, SettingsShape>()("bb-next/Settings") {
  static readonly layer = (settings: SettingsShape) => Layer.succeed(Settings)(settings);
}

export const readSettings = (
  argv: ReadonlyArray<string>,
  env: Record<string, string | undefined>,
): SettingsShape => {
  const flag = argv.indexOf("--port");
  const portText = flag >= 0 ? argv[flag + 1] : env["PORT"];
  const port = portText === undefined || portText === "" ? 4500 : Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`The port must be a number from 1 to 65535, not "${portText}".`);
  }
  return {
    dataDir: env["BB_NEXT_DATA"] || join(homedir(), ".bb-next"),
    host: "127.0.0.1",
    port,
    shellDir: fileURLToPath(new URL("../shell/dist", import.meta.url)),
  };
};
