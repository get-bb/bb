import { randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Credential, CredentialStore } from "@earendil-works/pi-ai";
import { KEY_BYTES, open, seal } from "./seal.js";

export const SIGN_INS_FILE_NAME = "sign-ins.json";
export const SIGN_INS_KEY_FILE_NAME = "sign-ins.key";

export interface SignInRecord {
  type: Credential["type"];
  at: number;
  expires?: number;
}

interface KeptSignIn extends SignInRecord {
  sealed: string;
}

interface Book {
  version: 1;
  device: string | null;
  items: Record<string, KeptSignIn>;
}

export interface SignInStore extends CredentialStore {
  records(): Record<string, SignInRecord>;
  put(providerId: string, credential: Credential): Promise<void>;
  deviceId(): string;
  onChange(listener: () => void): void;
}

export interface SignInStoreArgs {
  directory: string;
  now?: () => number;
  log?: (message: string, detail?: unknown) => void;
}

function isMissing(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "ENOENT";
}

export function createSignInStore(args: SignInStoreArgs): SignInStore {
  const now = args.now ?? Date.now;
  const bookPath = join(args.directory, SIGN_INS_FILE_NAME);
  const keyPath = join(args.directory, SIGN_INS_KEY_FILE_NAME);
  const chains = new Map<string, Promise<unknown>>();
  const listeners = new Set<() => void>();
  let book: Book | null = null;
  let key: Buffer | null = null;

  function ensureDirectory(): void {
    mkdirSync(args.directory, { recursive: true, mode: 0o700 });
  }

  function loadKey(): Buffer {
    if (key !== null) {
      return key;
    }
    ensureDirectory();
    try {
      const kept = Buffer.from(readFileSync(keyPath, "utf8").trim(), "base64");
      if (kept.length !== KEY_BYTES) {
        throw new Error(`${keyPath} does not hold a key`);
      }
      chmodSync(keyPath, 0o600);
      key = kept;
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
      const made = randomBytes(KEY_BYTES);
      writeFileSync(keyPath, `${made.toString("base64")}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      key = made;
    }
    return key;
  }

  function load(): Book {
    if (book !== null) {
      return book;
    }
    try {
      const parsed = JSON.parse(readFileSync(bookPath, "utf8")) as Book;
      book = {
        version: 1,
        device: typeof parsed.device === "string" ? parsed.device : null,
        items: { ...parsed.items },
      };
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
      book = { version: 1, device: null, items: {} };
    }
    return book;
  }

  function persist(): void {
    ensureDirectory();
    const temporary = `${bookPath}.${randomUUID()}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(load(), null, 2)}\n`, {
      mode: 0o600,
    });
    renameSync(temporary, bookPath);
    chmodSync(bookPath, 0o600);
  }

  function changed(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function queue<T>(providerId: string, task: () => Promise<T>): Promise<T> {
    const run = (chains.get(providerId) ?? Promise.resolve()).then(task, task);
    chains.set(
      providerId,
      run.catch(() => undefined),
    );
    return run;
  }

  function readNow(providerId: string): Credential | undefined {
    const kept = load().items[providerId];
    if (kept === undefined) {
      return undefined;
    }
    try {
      return open<Credential>(loadKey(), providerId, kept.sealed);
    } catch (error) {
      args.log?.(
        `the kept sign-in for ${providerId} could not be opened and counts as signed out`,
        error,
      );
      return undefined;
    }
  }

  function writeNow(providerId: string, credential: Credential): void {
    load().items[providerId] = {
      sealed: seal(loadKey(), providerId, credential),
      type: credential.type,
      at: now(),
      ...(credential.type === "oauth" ? { expires: credential.expires } : {}),
    };
    persist();
  }

  return {
    async read(providerId) {
      return readNow(providerId);
    },

    async list() {
      return Object.entries(load().items).map(([providerId, kept]) => ({
        providerId,
        type: kept.type,
      }));
    },

    modify(providerId, change) {
      return queue(providerId, async () => {
        const current = readNow(providerId);
        const next = await change(current);
        if (next === undefined) {
          return current;
        }
        writeNow(providerId, next);
        changed();
        return next;
      });
    },

    delete(providerId) {
      return queue(providerId, async () => {
        if (load().items[providerId] === undefined) {
          return;
        }
        delete load().items[providerId];
        persist();
        changed();
      });
    },

    put(providerId, credential) {
      return queue(providerId, async () => {
        writeNow(providerId, credential);
        changed();
      });
    },

    records() {
      const records: Record<string, SignInRecord> = {};
      for (const [providerId, kept] of Object.entries(load().items)) {
        records[providerId] = {
          type: kept.type,
          at: kept.at,
          ...(kept.expires === undefined ? {} : { expires: kept.expires }),
        };
      }
      return records;
    },

    deviceId() {
      const state = load();
      if (state.device === null) {
        state.device = randomUUID();
        persist();
      }
      return state.device;
    },

    onChange(listener) {
      listeners.add(listener);
    },
  };
}
