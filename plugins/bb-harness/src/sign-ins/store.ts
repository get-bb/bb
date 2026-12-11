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
import { accountIdFor, providerOfAccount } from "./accounts.js";

export const SIGN_INS_FILE_NAME = "sign-ins.json";
export const SIGN_INS_KEY_FILE_NAME = "sign-ins.key";

export interface SignInRecord {
  type: Credential["type"];
  at: number;
  expires?: number;
}

interface KeptSignIn extends SignInRecord {
  sealed: string;
  added?: number;
  label?: string;
  ranOut?: number;
}

interface Book {
  version: 1;
  device: string | null;
  items: Record<string, KeptSignIn>;
  defaults?: Record<string, string>;
}

export interface AccountRecord extends SignInRecord {
  id: string;
  provider: string;
  label: string | undefined;
  ranOut?: true;
}

export interface SignInStore extends CredentialStore {
  records(): Record<string, SignInRecord>;
  put(
    providerId: string,
    credential: Credential,
    label?: string,
  ): Promise<void>;
  accounts(providerId: string): AccountRecord[];
  defaultAccount(providerId: string): string | undefined;
  setDefault(accountId: string): Promise<void>;
  rename(accountId: string, label: string): Promise<void>;
  markRanOut(accountId: string): Promise<void>;
  newAccountId(providerId: string): string;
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
        ...(parsed.defaults === undefined
          ? {}
          : { defaults: { ...parsed.defaults } }),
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

  function writeNow(
    providerId: string,
    credential: Credential,
    label?: string,
  ): void {
    const before = load().items[providerId];
    const named = before?.label ?? label;
    const at = now();
    load().items[providerId] = {
      sealed: seal(loadKey(), providerId, credential),
      type: credential.type,
      at,
      ...(credential.type === "oauth" ? { expires: credential.expires } : {}),
      added: before?.added ?? before?.at ?? at,
      ...(named === undefined ? {} : { label: named }),
    };
    persist();
  }

  function accountsNow(providerId: string): AccountRecord[] {
    return Object.entries(load().items)
      .filter(([id]) => providerOfAccount(id) === providerId)
      .map(([id, kept]) => ({
        id,
        provider: providerId,
        label: kept.label,
        type: kept.type,
        at: kept.at,
        ...(kept.expires === undefined ? {} : { expires: kept.expires }),
        ...(kept.ranOut === undefined ? {} : { ranOut: true as const }),
        order: kept.added ?? kept.at,
      }))
      .sort(
        (a, b) =>
          a.order - b.order ||
          (a.id === providerId ? -1 : b.id === providerId ? 1 : 0) ||
          a.id.localeCompare(b.id),
      )
      .map(({ order: _order, ...account }) => account);
  }

  function defaultNow(providerId: string): string | undefined {
    const accounts = accountsNow(providerId);
    const chosen = load().defaults?.[providerId];
    return (
      accounts.find((account) => account.id === chosen)?.id ?? accounts[0]?.id
    );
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
        const defaults = load().defaults;
        const owner = providerOfAccount(providerId);
        if (defaults?.[owner] === providerId) {
          delete defaults[owner];
        }
        persist();
        changed();
      });
    },

    accounts(providerId) {
      return accountsNow(providerId);
    },

    defaultAccount(providerId) {
      return defaultNow(providerId);
    },

    setDefault(accountId) {
      return queue(accountId, async () => {
        if (load().items[accountId] === undefined) {
          throw new Error(`There is no account "${accountId}"`);
        }
        const state = load();
        state.defaults = {
          ...state.defaults,
          [providerOfAccount(accountId)]: accountId,
        };
        persist();
        changed();
      });
    },

    rename(accountId, label) {
      return queue(accountId, async () => {
        const kept = load().items[accountId];
        if (kept === undefined) {
          throw new Error(`There is no account "${accountId}"`);
        }
        const named = label.trim();
        if (named === "") {
          delete kept.label;
        } else {
          kept.label = named;
        }
        persist();
        changed();
      });
    },

    markRanOut(accountId) {
      return queue(accountId, async () => {
        const kept = load().items[accountId];
        if (kept === undefined || kept.ranOut !== undefined) {
          return;
        }
        kept.ranOut = now();
        persist();
        changed();
      });
    },

    newAccountId(providerId) {
      if (accountsNow(providerId).length === 0) {
        return providerId;
      }
      for (;;) {
        const id = accountIdFor(providerId, randomBytes(4).toString("hex"));
        if (load().items[id] === undefined) {
          return id;
        }
      }
    },

    put(providerId, credential, label) {
      return queue(providerId, async () => {
        writeNow(providerId, credential, label);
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
