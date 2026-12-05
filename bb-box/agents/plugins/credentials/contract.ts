import { contract, op, service, slot, Type } from "@bb-box/agents-plugin";
import type { ConnectorTraits, MachineOwner } from "../machines/connector.ts";
import type { Sealed } from "./crypto.ts";
import type { Masker, Secret } from "./mask.ts";

/** When an item is on a sandbox: on every one its threads use, or only where its owner says. */
export type Inject = "always" | "ask";
/** Whose store: a person's own, or the server's (`workspace`), which its owner keeps. */
export type Scope = "personal" | "workspace";

/** What a file item's content may be at most, in bytes of UTF-8. */
export const MAX_FILE_BYTES = 256 * 1024;
/** What an env item's value may be at most. */
export const MAX_ENV_CHARS = 16 * 1024;
export const MAX_ITEMS = 100;
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/**
 * The folders under a machine's home that hold the token a daemon is that machine by: bb box's
 * program's (`.bb-box`) and Agents' own daemon's (`.agents`), which the same computer may have.
 */
export const DAEMON_FOLDERS: readonly string[] = [".bb-box", ".agents"];

/** An item as every operation gives it: what it is called and when it is used. Never its value. */
export type CredentialItem = {
  id: string;
  kind: "env" | "file";
  /** An env item's variable. */
  name?: string;
  /** A file item's place, as `~/…`. */
  path?: string;
  /** A file item's mode, as a number: 0o600 unless it was given. */
  mode?: number;
  label?: string;
  inject: Inject;
  createdAt: number;
  updatedAt: number;
  /** The id of the person who put it there. */
  createdBy: string;
};

/** An item as it is kept: what is listed, and its value sealed. */
export type StoredItem = CredentialItem & Sealed;

/** A store as it is kept. There is no value in it that can be read without the deployment's key. */
export type StoredCredentials = { salt: string; items: StoredItem[] };

/** What a request to use items carries in `data`: the items asked about, by name. */
export type CredentialsRequestData = {
  machine: string;
  items: {
    id: string;
    kind: "env" | "file";
    name: string;
    label?: string;
    scope: Scope;
  }[];
};

/** What goes onto a sandbox for one thread. The values are here: this never leaves the server. */
export type Given = {
  env: Record<string, string>;
  files: { path: string; content: string; mode: number }[];
};

/** The machine a thread is about to use, as whatever gives credentials is told of it. */
export type GivenTo = {
  id: string;
  name: string;
  traits: ConnectorTraits;
  owner: MachineOwner;
};

/**
 * Something other than the store that has credentials for a thread: a plugin that holds a
 * person's sign-in to a service. It is asked beside the store, and what it names is masked by
 * the same masker. It decides for itself where its values go; the store's own items win over
 * its environment where both set the same name.
 */
export type CredentialSource = {
  id: string;
  /** What goes onto this machine for the thread this is asked in. */
  give(machine: GivenTo): Promise<Given>;
  /** Every value of its that the thread could come to hold, to be masked wherever it is read. */
  secrets(): Promise<Secret[]>;
};

const ScopeShape = Type.Union([
  Type.Literal("personal"),
  Type.Literal("workspace"),
]);
const InjectShape = Type.Union([Type.Literal("always"), Type.Literal("ask")]);
const ItemShape = Type.Unsafe<CredentialItem>(Type.Any());
const Listed = Type.Object({ items: Type.Array(ItemShape) });

/**
 * A path a file item may have, as `~/…`, or null. Only a place under the home directory is
 * taken, written from `~`: where a machine's home is cannot be known when the item is stored.
 * A daemon's own folder is refused, since a file there could make the machine someone else's.
 */
export function homePath(path: string): string | null {
  if (path.includes("\0") || path.length > 1024 || !path.startsWith("~/"))
    return null;
  const parts = path.slice(2).split("/");
  if (parts.some((part) => part === "" || part === "." || part === ".."))
    return null;
  if (DAEMON_FOLDERS.includes(parts[0]!.toLowerCase())) return null;
  return `~/${parts.join("/")}`;
}

export const credentials = contract("credentials", {
  list: op({
    scope: "store",
    audit: false,
    input: Type.Object({ scope: ScopeShape }),
    own: (input) => input.scope === "personal",
    output: Listed,
    description:
      "The stored credentials of a person (`personal`) or of the server (`workspace`): what each is called and when it is used. Values are never returned.",
    doors: { http: { method: "GET", path: "/credentials" } },
  }),
  set: op({
    scope: "store",
    kind: "write",
    // What is typed is sealed into the store and nowhere else: the audit log keeps "[secret]".
    secret: ["value", "content"],
    input: Type.Object({
      scope: ScopeShape,
      /** The item to replace. Absent: the one of this name or path, or a new one. */
      id: Type.Optional(Type.String()),
      kind: Type.Union([Type.Literal("env"), Type.Literal("file")]),
      name: Type.Optional(Type.String()),
      value: Type.Optional(Type.String()),
      path: Type.Optional(Type.String()),
      content: Type.Optional(Type.String()),
      mode: Type.Optional(Type.Number()),
      inject: InjectShape,
      label: Type.Optional(Type.String({ maxLength: 120 })),
    }),
    own: (input) => input.scope === "personal",
    output: Type.Object({ item: ItemShape }),
    description:
      "Store an environment variable or a file, or replace one. The server's store is changed by its owner.",
    doors: { http: { method: "PUT", path: "/credentials" } },
  }),
  setInject: op({
    scope: "store",
    kind: "write",
    input: Type.Object({
      scope: ScopeShape,
      id: Type.String(),
      inject: InjectShape,
    }),
    own: (input) => input.scope === "personal",
    output: Type.Object({ item: ItemShape }),
    description:
      "Say when an item is given to a machine that started empty: always, or only where its owner says",
    doors: { http: { method: "POST", path: "/credentials/:id/inject" } },
  }),
  remove: op({
    scope: "store",
    kind: "write",
    input: Type.Object({ scope: ScopeShape, id: Type.String() }),
    own: (input) => input.scope === "personal",
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Take an item out of a store",
    doors: { http: { method: "DELETE", path: "/credentials/:id" } },
  }),
  answer: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    input: Type.Object({
      threadId: Type.String(),
      requestId: Type.String(),
      /** `all` or `none`. Absent: the items named in `allow`, and no others. */
      action: Type.Optional(
        Type.Union([Type.Literal("all"), Type.Literal("none")]),
      ),
      /** The ids of the items to use in this thread. The others asked about are declined. */
      allow: Type.Optional(Type.Array(Type.String())),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description:
      "Say which stored credentials that ask first may be used in a thread. Only the thread's owner may.",
    doors: {
      http: {
        method: "POST",
        path: "/credentials/:threadId/requests/:requestId",
      },
    },
  }),

  /**
   * A store as it is kept, for the thread that will use it. What crosses between actors is
   * ciphertext: the thread opens it with the deployment's key, where a command is about to run.
   */
  sealed: op({
    scope: "store",
    internal: true,
    audit: false,
    input: Type.Object({ scope: ScopeShape }),
    own: (input) => input.scope === "personal",
    output: Type.Unsafe<StoredCredentials>(Type.Any()),
  }),
  /** Keep what a person typed into the agent's form as env items of their own, used always. */
  keep: op({
    scope: "store",
    kind: "write",
    internal: true,
    secret: ["values"],
    input: Type.Object({
      by: Type.String(),
      values: Type.Record(Type.String(), Type.String()),
    }),
    own: () => true,
    output: Type.Object({ kept: Type.Array(Type.String()) }),
  }),
  /**
   * The record of a use: which items, by name, were given to which machine for a thread. It
   * does nothing but be written down, which is what puts it in the server's audit log.
   */
  used: op({
    scope: "thread",
    kind: "write",
    internal: true,
    input: Type.Object({
      threadId: Type.String(),
      machine: Type.String(),
      env: Type.Array(Type.String()),
      files: Type.Array(Type.String()),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Stored credentials were given to a machine for a thread",
  }),

  /**
   * What goes onto a machine for the thread this is asked in. Asked by whatever reaches
   * machines, before a command runs or a file is touched. For a machine that is not blank it is
   * always nothing: a person's own computer has its owner's own logins. On a machine everyone
   * shares it is the server's items only: what a person stored for themselves is not put where
   * their teammates' threads work.
   */
  forThread: service<
    (machine: {
      id: string;
      name: string;
      traits: ConnectorTraits;
      owner: MachineOwner;
    }) => Promise<Given>
  >({ description: "The stored credentials a thread may use on a machine" }),
  /** What other plugins add to `forThread` and to `mask`: one entry per plugin that has any. */
  source: slot<CredentialSource>({
    key: "id",
    description:
      "A plugin's own credentials for a thread, given and masked with the stored ones",
  }),
  /** A masker for everything stored that the thread could come to hold, used or not. */
  mask: service<(threadId?: string) => Promise<Masker>>({
    description: "Replaces stored values in text with their names",
  }),
});
