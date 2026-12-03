import { contract, op, service, slot, Type } from "@do-code/plugin";
import type { DirEntry, Terminal, TerminalOutput } from "@do-code/protocol";
import type { MachineTarget } from "./env.ts";

import type {
  ConnectorTraits,
  MachineConnector,
  MachineOwner,
  MachineProvider,
  MachineReport,
} from "./connector.ts";

export type {
  Boot,
  ConnectorTraits,
  DirectConnector,
  EnrolledConnector,
  MachineCapabilities,
  MachineConnector,
  MachineOwner,
  MachineProvider,
  MachineReport,
  MachineSpec,
  ProvisionedConnector,
} from "./connector.ts";

/** A connector a deployment offers, as it is put to whoever is choosing one. */
export type MachineKind = {
  id: string;
  label: string;
  description: string;
  traits: ConnectorTraits;
  /**
   * Whether one can be added with `machines.create`. Not so for a kind that is one
   * thread's alone: every thread already has its own.
   */
  addable: boolean;
};

/**
 * A machine a thread can work on: a sandbox the app started, or a computer somebody enrolled.
 * A thread has no machine built in. It works on these, and which it is working on is one of
 * its resources.
 */
export type Machine = {
  id: string;
  /** What the agent calls it. Unique among the machines a thread may use. */
  name: string;
  /** The id of the connector it came through. `kind` is the same, under its older name. */
  connector: string;
  kind: string;
  /** The connector's traits as they were when the machine was made: the rules go by these. */
  traits: ConnectorTraits;
  /** The thread that started it, the person who enrolled it, or the server (`workspace`). */
  owner: MachineOwner;
  /** What its provider knows it as, where it has one. */
  externalId?: string;
  /** Whoever added or enrolled it. */
  ownerId: string | null;
  /**
   * Somebody's own computer, for what shows machines. It says no more than the traits and the
   * owner do (`lived-in`, owned by a person), and no rule is written against it.
   */
  personal: boolean;
  /** Whether it has real programs: git, a package manager, a compiler. */
  realPrograms: boolean;
  readOnly: boolean;
  /**
   * Whether every thread may use it. A machine of the server's always is. A person's machine
   * that is not serves only the threads its owner starts.
   */
  shared: boolean;
  /** A machine reached through its daemon: whether the daemon is connected right now. */
  online?: boolean;
  /** What it said of itself when it connected. */
  report?: MachineReport;
  /**
   * A machine reached through its daemon, where the deployment serves one to compare with:
   * `current` when its daemon is that one, `updating` when it is not and keeps itself up to
   * date, `outdated` when it is not and someone has to run the install command there again.
   */
  daemon?: "current" | "updating" | "outdated";
  /**
   * A computer held by another app (bb box's Machines): the members it is shared with one by
   * one, told only to whoever may change it, and what sharing it means, in words for a page.
   */
  sharedWith?: { id: string; name: string }[];
  sharing?: string;
  createdAt: number;
};

/** A computer asking to be paired, as it is shown to the person about to agree. */
export type Pairing = {
  code: string;
  name: string;
  platform: string;
  hostname: string;
  home: string;
  readOnly: boolean;
};

const MachineShape = Type.Unsafe<Machine>(Type.Any());

/** A machine as the agent's `machines` tool lists it. */
export type ListedMachine = {
  name: string;
  connector: string;
  traits: string;
  up: boolean | null;
  own: boolean;
  usable: boolean;
  /** Other live threads with a folder or a worktree on it. */
  working: { thread: string; title: string; where: string[] }[];
};

export type { DirEntry, Terminal, TerminalOutput } from "@do-code/protocol";
/** The most entries one listing answers with. */
export const MAX_DIR_ENTRIES = 2000;
/** The largest file `readFile` answers with. */
export const MAX_READ_BYTES = 1024 * 1024;
/** The largest picture `readMedia` answers with. */
export const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
/** The pictures `readMedia` answers with, by the end of the file's name: ones that cannot run anything. */
// What kind of picture a path names: shared with the page, which asks for links to them.
export { MEDIA_TYPES, mediaTypeOf } from "@do-code/protocol";
/** What a `preview` resource carries: a port of a machine that a person can open. */
export type PreviewData = { machine: string; port: number; title?: string };
/** A preview that is open: where it is loaded, and until when unless it is used. */
export type OpenPreview = {
  previewId: string;
  url: string;
  expiresAt: number;
  machine: string;
  port: number;
};

export const machines = contract("machines", {
  kinds: op({
    scope: "app",
    input: Type.Object({}),
    output: Type.Unsafe<{
      kinds: MachineKind[];
      default: string;
      deploymentDefault: string;
      /** What the deployment names that no connector is called, in a sentence. */
      misnamed?: string;
    }>(Type.Any()),
    description:
      "The connectors this deployment offers, and the one a thread's own sandbox is started from: the owner's choice where there is one, the deployment's otherwise",
    doors: { http: { method: "GET", path: "/machines/kinds" } },
  }),
  setDefault: op({
    scope: "app",
    kind: "write",
    allow: "owner",
    input: Type.Object({
      /** A connector that starts a sandbox for a thread, `none`, or null for the deployment's. */
      kind: Type.Union([Type.String(), Type.Null()]),
    }),
    output: Type.Object({ default: Type.String() }),
    description: "Choose the connector threads get a sandbox of their own from. The owner's.",
    doors: { http: { method: "PUT", path: "/machines/default" } },
  }),
  list: op({
    scope: "app",
    input: Type.Object({}),
    output: Type.Object({ machines: Type.Array(MachineShape) }),
    description: "The server's machines, what people share, and the caller's own computers",
    doors: { http: { method: "GET", path: "/machines" } },
  }),
  create: op({
    scope: "app",
    kind: "write",
    // Adding a machine from settings is a person's. The agent adds through its `machines`
    // tool, where a machine kept for everyone is asked about first.
    person: true,
    input: Type.Object({
      kind: Type.String(),
      name: Type.Optional(Type.String({ maxLength: 40 })),
    }),
    output: MachineShape,
    description: "Add a machine for every thread",
    doors: { http: { method: "POST", path: "/machines", status: 201 } },
  }),
  delete: op({
    scope: "app",
    kind: "write",
    input: Type.Object({ machineId: Type.String() }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description:
      "Delete a machine at its provider, with everything on it, or remove a paired computer",
    doors: { http: { method: "DELETE", path: "/machines/:machineId" } },
  }),
  /**
   * The machines a thread may use right now. Asked before every use: what a thread was last
   * told is what it was told, and this is what is so.
   */
  usable: op({
    scope: "app",
    internal: true,
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({
      machines: Type.Array(
        Type.Unsafe<Machine & { machineKey: string; home: string | null; given?: boolean }>(
          Type.Any(),
        ),
      ),
    }),
  }),

  /**
   * Pairing a person's own computer. The program on it asks, is given a code to show, and
   * waits; a signed-in person confirms the code; the program then collects its token, once.
   * The three operations the program reaches are called by the gateway on its behalf, from
   * routes that need no session: nothing they do matters until a person confirms.
   */
  pairStart: op({
    scope: "app",
    kind: "write",
    internal: true,
    // What it answers is the secret that later collects the token.
    audit: false,
    input: Type.Object({
      name: Type.Optional(Type.Unknown()),
      hostname: Type.Optional(Type.Unknown()),
      platform: Type.Optional(Type.Unknown()),
      home: Type.Optional(Type.Unknown()),
      readOnly: Type.Optional(Type.Unknown()),
      /** The app's own address, which the link a person opens starts with. */
      origin: Type.String(),
    }),
    output: Type.Object({
      code: Type.String(),
      pollToken: Type.String(),
      verifyUrl: Type.String(),
      expiresAt: Type.Number(),
    }),
  }),
  pairPoll: op({
    scope: "app",
    kind: "write",
    internal: true,
    audit: false,
    secret: ["pollToken"],
    input: Type.Object({ pollToken: Type.Optional(Type.Unknown()) }),
    /** `approved` comes with the computer and its token, and is answered exactly once. */
    output: Type.Object({
      status: Type.Union([
        Type.Literal("pending"),
        Type.Literal("approved"),
        Type.Literal("expired"),
      ]),
      computerId: Type.Optional(Type.String()),
      name: Type.Optional(Type.String()),
      token: Type.Optional(Type.String()),
    }),
  }),
  /** The computer a connecting program's token belongs to, or null. */
  daemonAuth: op({
    scope: "app",
    internal: true,
    audit: false,
    secret: ["token"],
    input: Type.Object({ token: Type.String() }),
    output: Type.Object({ computerId: Type.Union([Type.String(), Type.Null()]) }),
  }),
  pairing: op({
    scope: "app",
    input: Type.Object({ code: Type.String() }),
    output: Type.Unsafe<Pairing>(Type.Any()),
    description: "The computer asking to be paired under a code",
    doors: { http: { method: "GET", path: "/machines/pairing/:code" } },
  }),
  pair: op({
    scope: "app",
    kind: "write",
    // A computer is somebody's own: only its person lets the app onto it.
    person: true,
    input: Type.Object({
      code: Type.String(),
      name: Type.Optional(Type.String({ maxLength: 40 })),
      /** True: every thread may use it. False: only threads its owner starts. */
      shared: Type.Optional(Type.Boolean()),
    }),
    output: MachineShape,
    description: "Confirm a computer's pairing code, making it the caller's computer",
    doors: { http: { method: "POST", path: "/machines/pairing/:code", status: 201 } },
  }),
  update: op({
    scope: "app",
    kind: "write",
    person: true,
    input: Type.Object({
      machineId: Type.String(),
      name: Type.Optional(Type.String({ maxLength: 40 })),
      shared: Type.Optional(Type.Boolean()),
      /** A computer held by another app: make it read-only, or not (its daemon's own stands). */
      readOnly: Type.Optional(Type.Boolean()),
    }),
    output: MachineShape,
    description:
      "Rename a paired computer, say whether every thread may use it, or make it read-only. Sharing it lets the threads of whoever it is shared with run commands there as the user its daemon runs as, who can read and change whatever that user can",
    doors: { http: { method: "PATCH", path: "/machines/:machineId" } },
  }),
  /**
   * Share a computer held by another app with one member, or stop. Commands their threads run
   * there run as the user its daemon runs as (the machine's `sharing` says it in words).
   */
  share: op({
    scope: "app",
    kind: "write",
    person: true,
    input: Type.Object({ machineId: Type.String(), member: Type.String(), shared: Type.Boolean() }),
    output: MachineShape,
    description:
      "Share a computer with one member, or stop. Their threads then run commands there as the user its daemon runs as, who can read and change whatever that user can",
    doors: { http: { method: "PUT", path: "/machines/:machineId/members/:member" } },
  }),
  /** What a person runs on a computer of theirs to pair it, where computers are held elsewhere. */
  install: op({
    scope: "app",
    input: Type.Object({}),
    output: Type.Object({ command: Type.String(), server: Type.String() }),
    description: "The line a person runs on a computer of theirs to pair it",
    doors: { http: { method: "GET", path: "/machines/install" } },
  }),
  /**
   * Tell a paired computer's daemon to look for a newer one now, instead of at its next look.
   * `told` is whether it was there to tell and listens: one that is offline, or that does not
   * keep itself up to date, is not.
   */
  updateDaemon: op({
    scope: "app",
    kind: "write",
    person: true,
    input: Type.Object({ machineId: Type.String() }),
    output: Type.Object({ told: Type.Boolean() }),
    description: "Tell a paired computer's daemon to update itself now",
    doors: { http: { method: "POST", path: "/machines/:machineId/update-daemon" } },
  }),
  /** How one kind of machine comes to exist and is reached. */
  connector: slot<MachineConnector>({ key: "id", description: "A way to a kind of machine" }),
  /** The slot connectors had before they had traits. What is added here is a direct connector. */
  provider: slot<MachineProvider>({ key: "kind", description: "A kind of machine" }),

  /**
   * A daemon started with an enrollment token, becoming the machine the token was made for.
   * Called by the gateway on the daemon's behalf, from a route that needs no session: the token
   * is what guards it, it works once, and what it answers is that machine's own token.
   */
  enroll: op({
    scope: "app",
    kind: "write",
    internal: true,
    audit: false,
    secret: ["token"],
    input: Type.Object({
      token: Type.Optional(Type.Unknown()),
      platform: Type.Optional(Type.Unknown()),
      arch: Type.Optional(Type.Unknown()),
      hostname: Type.Optional(Type.Unknown()),
      home: Type.Optional(Type.Unknown()),
      capabilities: Type.Optional(Type.Unknown()),
      origin: Type.Optional(Type.String()),
    }),
    output: Type.Object({ computerId: Type.String(), name: Type.String(), token: Type.String() }),
  }),
  /**
   * Start a sandbox through a connector the app can make machines with. For a thread, the
   * sandbox is the thread's own; kept (`workspace`), it is one of the server's machines.
   * Resolves once its daemon has dialled in, or says why it did not.
   */
  provision: op({
    scope: "app",
    kind: "write",
    internal: true,
    input: Type.Object({
      threadId: Type.String(),
      connector: Type.Optional(Type.String()),
      name: Type.Optional(Type.String({ maxLength: 40 })),
      keep: Type.Union([Type.Literal("thread"), Type.Literal("workspace")]),
    }),
    output: MachineShape,
  }),
  /** Switch a machine the app manages on or off. Starting waits for its daemon to dial in. */
  power: op({
    scope: "app",
    kind: "write",
    internal: true,
    input: Type.Object({
      machineId: Type.String(),
      to: Type.Union([Type.Literal("running"), Type.Literal("stopped")]),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
  }),
  /**
   * Word to a machine's provider that the machine is being worked on, where the provider stops
   * what it takes to be idle and cannot see the work (`ProvisionedConnector.used`). A thread
   * sends it for a machine it uses, every few minutes at most. `told` is false where there is
   * nobody to tell: a person's computer, or a provider that stops nothing by itself. A provider
   * that did not take the word fails the call.
   */
  inUse: op({
    scope: "app",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({ machineId: Type.String() }),
    output: Type.Object({ told: Type.Boolean() }),
  }),
  /**
   * Run a command on a machine with no thread behind it: for a plugin's own upkeep, such as the
   * git plugin's worktree sweep. Not a computer of someone who is no longer a member. Never wakes one: a machine that is not up is unavailable.
   */
  run: op({
    scope: "app",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      machineId: Type.String(),
      command: Type.String(),
      cwd: Type.Optional(Type.String()),
      timeoutMs: Type.Optional(Type.Number()),
    }),
    output: Type.Object({
      exitCode: Type.Number(),
      output: Type.String(),
      timedOut: Type.Boolean(),
    }),
  }),
  /** What a thread sees when it looks at machines: what it may use, and what it could ask for. */
  overview: op({
    scope: "app",
    internal: true,
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({ machines: Type.Array(Type.Unsafe<ListedMachine>(Type.Any())) }),
  }),
  /** Let a thread onto a machine it asked its owner for. */
  grant: op({
    scope: "app",
    kind: "write",
    internal: true,
    input: Type.Object({
      threadId: Type.String(),
      machine: Type.String(),
      /** Who is answering. Only the machine's owner is listened to. */
      by: Type.String(),
      allow: Type.Boolean(),
    }),
    output: Type.Object({ ok: Type.Boolean() }),
  }),
  /** Answer a thread that asked to use somebody's machine. Only the machine's owner can. */
  answerRequest: op({
    scope: "thread",
    kind: "write",
    // Answered by the computer's owner, who need not be anyone in the thread that asked: the
    // operation holds the answer to that person itself.
    thread: "read",
    person: true,
    input: Type.Object({
      threadId: Type.String(),
      requestId: Type.String(),
      action: Type.Union([Type.Literal("allow"), Type.Literal("deny")]),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Allow a thread onto a computer of yours it asked for, or not now",
    doors: { http: { method: "POST", path: "/machines/:threadId/requests/:requestId" } },
  }),

  /**
   * The computer capability: what any plugin uses to run something on a machine a thread may
   * use. A plugin has no other way onto a machine, so what it does there is these calls.
   */
  exec: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      /** The machine's name. Absent: the one the thread is working on. */
      machine: Type.Optional(Type.String()),
      command: Type.String(),
      cwd: Type.Optional(Type.String()),
      timeoutMs: Type.Optional(Type.Number()),
      env: Type.Optional(Type.Record(Type.String(), Type.String())),
      /**
       * False for a look nobody asked for, such as keeping a list fresh: a sandbox that was
       * stopped is then left stopped and the call fails, where any other call starts it.
       */
      wake: Type.Optional(Type.Boolean()),
    }),
    output: Type.Object({
      exitCode: Type.Number(),
      output: Type.String(),
      timedOut: Type.Boolean(),
      /** The machine it ran on, by name. */
      machine: Type.String(),
    }),
  }),
  readFile: op({
    scope: "thread",
    // The thread's machine, looked at: its creator's alone, as everything that acts is.
    thread: "write",
    // Asked by the app's files panel as the person, who must be able to read the thread.
    description: "Read a file on a machine the thread may use",
    input: Type.Object({
      threadId: Type.String(),
      machine: Type.Optional(Type.String()),
      path: Type.String(),
    }),
    /**
     * `text` is null when there is no such file, when it is binary, and when it is over the
     * cap (`MAX_READ_BYTES`): `binary` and `tooLarge` say which. `size` is the file's, in bytes.
     */
    output: Type.Object({
      text: Type.Union([Type.String(), Type.Null()]),
      size: Type.Optional(Type.Number()),
      binary: Type.Optional(Type.Boolean()),
      tooLarge: Type.Optional(Type.Boolean()),
    }),
  }),
  /**
   * A picture on a machine, for a reply that shows it (`![](path)`). It is a look and not a
   * use: a machine that was stopped is left stopped and the call fails, since a page that
   * draws a thread asks for every picture in it.
   */
  readMedia: op({
    scope: "thread",
    internal: true,
    input: Type.Object({
      threadId: Type.String(),
      machine: Type.Optional(Type.String()),
      path: Type.String(),
      /** Only what the thread kept of its replies, and no machine: a parent passing on a report. */
      kept: Type.Optional(Type.Boolean()),
    }),
    /**
     * `data` is the file in base64, null when there is no such file, when its name is not a
     * picture's (`MEDIA_TYPES`), and when it is over the cap (`MAX_MEDIA_BYTES`).
     */
    output: Type.Object({
      data: Type.Union([Type.String(), Type.Null()]),
      mimeType: Type.Optional(Type.String()),
      tooLarge: Type.Optional(Type.Boolean()),
    }),
  }),
  writeFile: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      machine: Type.Optional(Type.String()),
      path: Type.String(),
      text: Type.String(),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
  }),
  /**
   * A terminal: a shell on a real tty on a machine of the thread's, kept by the machine's
   * daemon. What it prints is read by offset, so whoever attaches late or again is replayed
   * from where they were; `GET /api/v1/threads/:threadId/terminals/:terminalId/stream?after=`
   * is the same reading as a stream of events.
   */
  terminalOpen: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      machine: Type.Optional(Type.String()),
      cols: Type.Number(),
      rows: Type.Number(),
      /** Where it starts. Absent: where the thread is working. */
      cwd: Type.Optional(Type.String()),
      /** A name to give it, or to attach to if it is open. Absent: one is made up. */
      terminalId: Type.Optional(Type.String({ pattern: "^[A-Za-z0-9_.-]{1,64}$" })),
      env: Type.Optional(Type.Record(Type.String(), Type.String())),
    }),
    output: Type.Unsafe<Terminal>(Type.Any()),
    description: "Open a terminal on a machine the thread may use",
    doors: { http: { method: "POST", path: "/threads/:threadId/terminals", status: 201 } },
  }),
  terminalWrite: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      terminalId: Type.String(),
      /** What is typed, as text. */
      data: Type.String(),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Type into a terminal",
    doors: { http: { method: "POST", path: "/threads/:threadId/terminals/:terminalId/write" } },
  }),
  terminalResize: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      terminalId: Type.String(),
      cols: Type.Number(),
      rows: Type.Number(),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Tell a terminal the size of its window",
    doors: { http: { method: "POST", path: "/threads/:threadId/terminals/:terminalId/resize" } },
  }),
  terminalClose: op({
    scope: "thread",
    kind: "write",
    thread: "write",
    audit: false,
    input: Type.Object({ threadId: Type.String(), terminalId: Type.String() }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "End a terminal",
    doors: { http: { method: "DELETE", path: "/threads/:threadId/terminals/:terminalId" } },
  }),
  terminalList: op({
    scope: "thread",
    // The thread's machine, looked at: its creator's alone, as everything that acts is.
    thread: "write",
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({ terminals: Type.Array(Type.Unsafe<Terminal>(Type.Any())) }),
    description: "A thread's terminals",
    doors: { http: { method: "GET", path: "/threads/:threadId/terminals" } },
  }),
  /** What a terminal printed after byte `after`, waiting up to `waitMs` for more or its end. */
  terminalRead: op({
    scope: "thread",
    // The thread's machine, looked at: its creator's alone, as everything that acts is.
    thread: "write",
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      terminalId: Type.String(),
      after: Type.Optional(Type.Number()),
      waitMs: Type.Optional(Type.Number()),
    }),
    output: Type.Unsafe<TerminalOutput>(Type.Any()),
    description: "Read what a terminal printed from an offset on",
    doors: { http: { method: "GET", path: "/threads/:threadId/terminals/:terminalId/output" } },
  }),
  /**
   * The machine whose port a thread means, awake. For the gateway, which then asks the port
   * through the machine's link: `/api/v1/threads/:threadId/ports/:port/<path>`.
   */
  portTarget: op({
    scope: "thread",
    internal: true,
    audit: false,
    input: Type.Object({ threadId: Type.String(), machine: Type.Optional(Type.String()) }),
    output: Type.Object({ machineId: Type.String(), machine: Type.String() }),
  }),
  /**
   * Give a port of a thread's machine a place of its own in a browser: `url` is
   * `<previewId>.<preview host>`, an origin to itself, where the server on the port is loaded
   * as it would be on the machine. The id is the whole permission, so the address is to be
   * shared no further than the thread: it lasts eight hours from its last use, until it is
   * closed, or until its thread is deleted. Asked again for the same port, the same address.
   */
  previewOpen: op({
    scope: "thread",
    kind: "write",
    thread: "read",
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      port: Type.Integer({ minimum: 1, maximum: 65535 }),
      machine: Type.Optional(Type.String()),
      /** How long it lasts unused, where less than the eight hours it otherwise does. */
      ttlMs: Type.Optional(Type.Number({ minimum: 1 })),
    }),
    output: Type.Unsafe<OpenPreview>(Type.Any()),
    description: "Open a port of the thread's machine as a preview with an address of its own",
    doors: { http: { method: "POST", path: "/threads/:threadId/previews", status: 201 } },
  }),
  previewClose: op({
    scope: "thread",
    kind: "write",
    thread: "read",
    audit: false,
    input: Type.Object({ threadId: Type.String(), previewId: Type.String() }),
    output: Type.Object({ ok: Type.Literal(true) }),
    description: "Close a preview: its address stops answering",
    doors: { http: { method: "DELETE", path: "/threads/:threadId/previews/:previewId" } },
  }),
  previewList: op({
    scope: "thread",
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({ previews: Type.Array(Type.Unsafe<OpenPreview>(Type.Any())) }),
    description: "A thread's open previews",
    doors: { http: { method: "GET", path: "/threads/:threadId/previews" } },
  }),
  /** The app's record of the previews that are open. For the thread's own operations above. */
  previewBook: op({
    scope: "app",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({
      threadId: Type.String(),
      open: Type.Optional(
        Type.Object({
          machineId: Type.String(),
          machine: Type.String(),
          port: Type.Number(),
          ttlMs: Type.Optional(Type.Number()),
        }),
      ),
      close: Type.Optional(Type.String()),
    }),
    output: Type.Object({ previews: Type.Array(Type.Unsafe<OpenPreview>(Type.Any())) }),
  }),
  listDir: op({
    scope: "thread",
    // The thread's machine, looked at: its creator's alone, as everything that acts is.
    thread: "write",
    // Asked by the app's files panel as the person, who must be able to read the thread.
    description: "List a directory on a machine the thread may use",
    input: Type.Object({
      threadId: Type.String(),
      machine: Type.Optional(Type.String()),
      /** Absent: where the thread is working. */
      path: Type.Optional(Type.String()),
    }),
    output: Type.Object({
      /** The directory listed, from the root. */
      path: Type.String(),
      entries: Type.Array(Type.Unsafe<DirEntry>(Type.Any())),
      /** Whether there were more than are listed. */
      truncated: Type.Boolean(),
    }),
  }),
  stat: op({
    scope: "thread",
    internal: true,
    input: Type.Object({
      threadId: Type.String(),
      machine: Type.Optional(Type.String()),
      path: Type.String(),
    }),
    /** Null when there is nothing there. */
    output: Type.Object({
      path: Type.String(),
      entry: Type.Union([Type.Unsafe<Omit<DirEntry, "name">>(Type.Any()), Type.Null()]),
    }),
  }),
  /** File names under a directory that contain `query`, as paths from that directory. */
  search: op({
    scope: "thread",
    // The thread's machine, looked at: its creator's alone, as everything that acts is.
    thread: "write",
    // Asked by the app's files panel as the person, who must be able to read the thread.
    description: "Find files by name under a directory on a machine the thread may use",
    input: Type.Object({
      threadId: Type.String(),
      machine: Type.Optional(Type.String()),
      query: Type.String(),
      path: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Number()),
    }),
    output: Type.Object({
      /** The directory searched, from the root. */
      path: Type.String(),
      entries: Type.Array(
        Type.Object({
          path: Type.String(),
          kind: Type.Union([Type.Literal("file"), Type.Literal("directory")]),
        }),
      ),
      truncated: Type.Boolean(),
    }),
  }),
  /**
   * Stop the sandboxes a thread owns now, and note that they were let go of: one that is not
   * used again is deleted `DOCODE_SANDBOX_KEEP_DAYS` later. For whatever decides a thread is
   * settled.
   */
  settleThread: op({
    scope: "thread",
    kind: "write",
    internal: true,
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({ stopped: Type.Array(Type.String()) }),
  }),
  /**
   * What the thread's alarm does, callable with a time: stop its own sandboxes that sat unused
   * past `DOCODE_SANDBOX_IDLE_MS`, and delete the ones a settle stopped that long ago.
   */
  sweep: op({
    scope: "thread",
    kind: "write",
    internal: true,
    input: Type.Object({ threadId: Type.String(), now: Type.Optional(Type.Number()) }),
    output: Type.Object({ stopped: Type.Array(Type.String()), deleted: Type.Array(Type.String()) }),
  }),
  /**
   * A machine of the thread was used from outside it: someone's browser asked a preview of one
   * of its ports. For a sandbox of the thread's own that is use like any other, so it is not
   * stopped as idle under whoever is looking. Answers when its last use is now written down as,
   * or null for a machine whose use is not kept (a person's computer, a shared one).
   */
  noteUse: op({
    scope: "thread",
    kind: "write",
    internal: true,
    audit: false,
    input: Type.Object({ threadId: Type.String(), machineId: Type.String() }),
    output: Type.Object({ usedAt: Type.Union([Type.Number(), Type.Null()]) }),
  }),
  /**
   * A machine by name, ready to be worked on, or why it cannot be; without a name, the one the
   * thread is working on. Filled in a thread only. It is for work on a machine that outlasts a
   * tool call, such as looking in on a command left running: a machine cannot cross an
   * operation's boundary, so this is a function of the thread's own and no operation. Given
   * the signal of the call it is for, it fails with `CallStopped` as soon as that call is
   * stopped, instead of waiting for a sandbox that is still being started or woken.
   */
  target: service<
    (name: string | undefined, signal?: AbortSignal) => Promise<MachineTarget | string>
  >({
    description: "A machine a thread may use, by name",
  }),
  /** The machine a thread is working on, and where on it. */
  current: op({
    scope: "thread",
    // Asked by the app's files panel as the person: the thread's creator, whose machine it is.
    // Whoever else reads the thread does not reach its machine.
    thread: "write",
    description: "The machine a thread works on, and where",
    input: Type.Object({ threadId: Type.String() }),
    output: Type.Object({
      machine: Type.Union([MachineShape, Type.Null()]),
      cwd: Type.Union([Type.String(), Type.Null()]),
      home: Type.Union([Type.String(), Type.Null()]),
    }),
  }),
  /** Say which machine a thread is working on from now on, and in which directory. */
  setCurrent: op({
    scope: "thread",
    kind: "write",
    internal: true,
    input: Type.Object({
      threadId: Type.String(),
      machine: Type.String(),
      cwd: Type.Optional(Type.String()),
    }),
    output: Type.Object({ ok: Type.Literal(true) }),
  }),
});
