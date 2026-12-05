import { existsSync, readdirSync } from "node:fs";
import * as path from "node:path";
import {
  DAEMONS_FOLDER,
  daemonFolderName,
} from "@bb-box/agents-computers/folder";

/**
 * The folder this run of the daemon keeps itself in: its config, jobs, log, audit and record of
 * updates. `BB_BOX_DAEMON_DIR` where it is set (the server's own computer, a test); otherwise
 * the folder of the server it was given, `~/.bb-box/daemon/<host>-<port>`; with no server, the
 * one bb box this computer is paired with. Undefined where it is paired with none and was given
 * no server.
 */
export function daemonFolder(options: {
  readonly home: string;
  readonly given: string | undefined;
  readonly server: string | undefined;
}): string | undefined {
  if (options.given !== undefined && options.given !== "") return options.given;
  const all = path.join(options.home, ...DAEMONS_FOLDER);
  if (options.server !== undefined) {
    let name: string;
    try {
      name = daemonFolderName(options.server);
    } catch {
      throw new Error(`${options.server} is not a server's address.`);
    }
    return path.join(all, name);
  }
  const paired = (() => {
    try {
      return readdirSync(all)
        .filter((name) => existsSync(path.join(all, name, "daemon.json")))
        .sort();
    } catch {
      return [];
    }
  })();
  if (paired.length > 1) {
    throw new Error(
      `This computer is paired with more than one bb box (${paired.join(", ")}, in ${all}). Say which: give its address, as when it was paired.`,
    );
  }
  return paired.length === 1 ? path.join(all, paired[0]!) : undefined;
}

/** The same server, written either way: trailing slashes do not count. */
export const sameServer = (a: string, b: string) =>
  a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
