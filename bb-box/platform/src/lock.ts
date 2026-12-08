/**
 * One platform per data folder. Two on one folder would each have their own hub and their own
 * backends over the same stores: a reader on one would not hear the other.
 *
 * The folder is claimed with `platform.lock`, which holds the process id and the port, before
 * anything else is opened in it, and freed when the process exits. A lock whose process is gone
 * is taken over. So is one whose process id now belongs to something else (after a restart of
 * the computer, say): nothing answers on its port, and it was written more than a minute ago.
 */
import {
  linkSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { CannotStart } from "./errors.ts";

export const lockName = "platform.lock";

/** A lock younger than this is held even while nothing answers on its port: it is starting. */
const startingMs = 60_000;

export interface Holder {
  readonly pid: number;
  readonly port: number;
}

const read = (file: string): Holder | undefined => {
  try {
    const holder = JSON.parse(readFileSync(file, "utf8"));
    return Number.isInteger(holder?.pid) && Number.isInteger(holder?.port)
      ? holder
      : undefined;
  } catch {
    return undefined;
  }
};

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const answers = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = createConnection({ host, port });
    const done = (yes: boolean) => {
      socket.destroy();
      resolve(yes);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(1000, () => done(false));
  });

/**
 * Claims `dataDir` for this process. Answers the process that holds it instead, if one does.
 * A second claim by the same process is a no-op.
 */
export const claimDataDir = async (
  dataDir: string,
  host: string,
  port: number,
): Promise<Holder | undefined> => {
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new CannotStart(
      code === "EEXIST" || code === "ENOTDIR"
        ? `${dataDir} is a file, not a folder. Move it away, or set BB_BOX_DATA to another folder.`
        : `${dataDir} cannot be made (${code}). Set BB_BOX_DATA to a folder you can write to.`,
    );
  }
  const file = join(dataDir, lockName);
  // Written whole under another name, then linked into place: whoever reads the lock reads all
  // of it, and of two at once only one can link.
  const mine = join(dataDir, `${lockName}.${process.pid}`);
  try {
    writeFileSync(mine, JSON.stringify({ pid: process.pid, port }), {
      mode: 0o600,
    });
  } catch (error) {
    throw new CannotStart(
      `${dataDir} cannot be written to (${(error as NodeJS.ErrnoException).code}). Make it ` +
        `writable, or set BB_BOX_DATA to another folder.`,
    );
  }
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        linkSync(mine, file);
        process.once("exit", () => {
          if (read(file)?.pid === process.pid) unlinkSync(file);
        });
        return undefined;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const holder = read(file);
      if (holder?.pid === process.pid) return undefined;
      let age: number;
      try {
        age = Date.now() - statSync(file).mtimeMs;
      } catch {
        continue; // freed meanwhile
      }
      // An unreadable lock is not one of ours (it is written whole): it is taken over.
      if (
        holder !== undefined &&
        running(holder.pid) &&
        (age < startingMs || (await answers(host, holder.port)))
      ) {
        return holder;
      }
      try {
        unlinkSync(file);
      } catch {
        // Taken over by another meanwhile; the next try sees it.
      }
    }
    throw new Error(`Could not claim the data folder ${dataDir}.`);
  } finally {
    try {
      unlinkSync(mine);
    } catch {
      // Already gone.
    }
  }
};

/** What a second start on a held folder is told. */
export const inUse = (dataDir: string, holder: Holder) =>
  `Another bb box is already using ${dataDir}, on port ${holder.port} ` +
  `(process ${holder.pid}): open that one, or set BB_BOX_DATA to another folder.`;
