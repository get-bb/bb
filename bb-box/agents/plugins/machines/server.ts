import {
  definePlugin,
  doc,
  fail,
  OpError,
  threadHost,
  timeline,
} from "@bb-box/agents-plugin";
import {
  defineExtension,
  defineTool,
  GenerationTask,
  hook,
  section,
  type ToolExecutionResult,
  type ToolRegistration,
  Type,
  wrapTool,
} from "@bb-box/agents-plugin/agent";
import type { TrustedServerApi } from "@bb-box/agents-plugin/trusted";
import {
  formatFileSize,
  MESSAGE_FILE_ID,
  messageFileNameOf,
  messageFilePrefix,
  type PendingRequest,
  SAVE_ATTACHMENT_TOOL,
} from "@bb-box/agents-protocol";
import type { Sandbox } from "@bb-box/agents-sandbox";
import { isMember, readableFrom, readConfig } from "@bb-box/agents-server";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
} from "@earendil-works/pi-durable/tools";
import { credentials } from "../credentials/contract.ts";
import { resources } from "../resources/contract.ts";
import {
  type ConnectorTraits,
  fromProvider,
  type MachineConnector,
  type MachineOwner,
  type HeldComputer,
  type MachineReport,
  rules,
} from "./connector.ts";
import {
  type ListedMachine,
  type LostMachine,
  type Machine,
  type MachineKind,
  machines,
} from "./contract.ts";
import { withCredentials } from "./credentialed.ts";
import { noLonger, type SavedComputer, savedIn } from "./saved.ts";
import { MachineEnv, type MachineTarget } from "./env.ts";
import { readPreparedImage } from "./images.ts";
import { capText, cutFromRead, OUTPUT_CAP_CHARS } from "./output-cap.ts";
import { stopIfAborted, unlessStopped } from "./stopping.ts";
import { implementPanels } from "./panels.ts";
import { DIRECT_SANDBOX, NONE } from "./providers.ts";

const context = BACKGROUND_CONTEXT;
/** How long what a thread was told about its machines is taken as still so. */
const USABLE_FOR_MS = 5_000;
/** Finding the machine a call is for is said in the log when it took this long. */
const SLOW_FIND_MS = 150;
const DEFAULT_EXEC_TIMEOUT_MS = 120_000;
const MAX_EXEC_TIMEOUT_MS = 600_000;

/** How many other threads are asked what they are working on, when a thread looks at machines. */
const MAX_THREADS_ASKED = 20;
/** The machine a server with none its threads could use is given (`machines.usable`). */
const SHARED_MACHINE = "mch_server";
const ANSWERED = "machines.request";

type MachineRow = {
  id: string;
  owner_id: string;
  kind: string;
  name: string;
  machine_key: string | null;
  home: string | null;
  read_only: number;
  shared: number;
  created_at: number;
  /** What the machines plugin keeps beside the row. Null on a row from before it did. */
  external_id: string | null;
  traits: string | null;
  owner: string | null;
  report: string | null;
};

/**
 * `given`: the computer the thread's starter works on by default, which the thread works on
 * until it settles on another (see `startersMachines`). It is said of one machine at most.
 */
type UsableMachine = Machine & {
  machineKey: string;
  home: string | null;
  given?: boolean;
};
/** A machine as it is put to people: without what only reaching it needs. */
const shown = ({
  machineKey: _key,
  home: _home,
  given: _given,
  ...machine
}: UsableMachine): Machine => machine;
/**
 * The machine a call that names none works on: the one the thread settled on, else the one it
 * was given, else the first that may be picked without being named. A thread that settled on a
 * machine it can no longer use has none: it never moves to another by itself.
 */
const workingOf = (
  list: UsableMachine[],
  settled: string | null,
): UsableMachine | undefined =>
  settled !== null
    ? list.find((one) => one.id === settled)
    : (list.find((one) => one.given === true) ??
      list.find(rules.pickedUnnamed));
type Target = MachineTarget & { machine: UsableMachine };

/**
 * Where a thread is working: the machine it settled on, and the directory there; with the
 * machine's name and whose it was when last seen, to say which it was once it is gone.
 */
const CurrentDoc = doc<{
  machineId: string | null;
  cwd: string | null;
  name?: string | null;
  ownerId?: string | null;
}>("machines.current", () => ({
  machineId: null,
  cwd: null,
  name: null,
  ownerId: null,
}));

const MACHINE_PARAMETER = Type.Optional(
  Type.String({
    description:
      "The machine to run this on, by name. Leave it out to use the one you are working on.",
  }),
);

/** The tools that work on a machine: not offered where a thread has none it may use. */
const NEEDS_A_MACHINE = new Set([
  "read",
  "write",
  "edit",
  "bash",
  "background",
  SAVE_ATTACHMENT_TOOL,
]);

const failed = (text: string): ToolExecutionResult => ({
  isError: true,
  output: [{ type: "text", text }],
});

/** An attached file's name as a file's on a machine: no separators, no control characters. */
export function attachmentFileName(name: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is taken out
  const safe = name.replace(/[\\/\u0000-\u001f\u007f]/g, "_").trim();
  return safe === "" || safe === "." || safe === ".."
    ? "file"
    : safe.slice(0, 200);
}

const said = (text: string): ToolExecutionResult => ({
  output: [{ type: "text", text }],
});

/** A call that did nothing: refused, or with nowhere to run. The page says it did not run. */
const refused = (text: string): ToolExecutionResult => ({
  ...failed(text),
  details: { notRun: true },
});
/**
 * A computer whose program is not connected runs nothing: said before the call is tried, from
 * what its app said of it when the call looked it up.
 */
const offline = (machine: Machine): string | undefined =>
  machine.off !== undefined
    ? `Nothing ran: ${machine.off}`
    : machine.online === false
      ? `Nothing ran: ${machine.name} is offline. Nothing runs there until its program is running again.`
      : undefined;
/**
 * What a thread with no machine is answered, and the agent told: where a computer comes from. In
 * bb box that is the Machines app, which pairs and shares them.
 */
const NO_MACHINE =
  "This thread has no machine to work on: the person who started it has no computer here. They can pair one of their own in the Machines app, or have one shared with them; this thread then works on it.";
/** The machines a thread may be given or work on by default: none that is off. */
const workable = (list: UsableMachine[]) =>
  list.filter((one) => one.off === undefined);

/** `read` as pi-durable describes it, with what is sent of a long file as it is here. */
const READ_DESCRIPTION = `Read the contents of a file. Supports text files and images (jpg, png, gif, webp). Images are sent as attachments. Text is read up to 2000 lines or 50KB, and of that you are sent at most ${OUTPUT_CAP_CHARS / 1000}k characters: the start and the end, with the lines left out named between them. Use offset/limit to read a part of a large file, and search it (grep) to find the part you need.`;
const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * What was written to each machine for this thread from the credential store: each file's path
 * and a digest of it, by machine id, so that a file is written once and again when it changes.
 */
const CredentialFilesDoc = doc<{
  written: Record<string, Record<string, string>>;
}>("machines.credential-files", () => ({ written: {} }));

/** The threads asking to use somebody's machine, until its owner answers. */
const RequestsDoc = doc<{
  requests: Record<
    string,
    // `machineId`: the computer asked for, by its id (absent in one asked before ids were kept).
    {
      id: string;
      machineId?: string;
      machine: string;
      reason: string;
      createdAt: number;
    }
  >;
}>("machines.requests", () => ({ requests: {} }));

function randomId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let text = "";
  for (const byte of bytes) text += (byte % 36).toString(36);
  return `${prefix}_${text}`;
}

/**
 * Machines: where a thread's tools run. A thread has none built in. It may use the server's
 * machines, the sandboxes it or its parents started, and the computers of whoever started
 * it; it says which on a call when there is more than one, and whether it may is looked up
 * before every use. What kind a machine is never decides anything here: its traits do.
 */
export const machinesPlugin = definePlugin({
  manifest: {
    id: "machines",
    name: "Machines",
    description:
      "The machines threads work on, and the file and shell tools' way onto them.",
    core: true,
  },
  contracts: [machines],
  server(bb: TrustedServerApi) {
    const config = readConfig(bb.env);

    /** A connector by id. What was added the older way is a direct connector. */
    const connectorOf = (id: string): MachineConnector | null => {
      const connector = bb.find(machines.connector, id);
      if (connector !== null) return connector;
      const provider = bb.find(machines.provider, id);
      return provider === null ? null : fromProvider(provider);
    };
    const everyConnector = (): MachineConnector[] => [
      ...bb.read(machines.connector),
      ...bb.read(machines.provider).map(fromProvider),
    ];
    /**
     * What the deployment names in AGENTS_SANDBOX or AGENTS_SANDBOX_KINDS that no connector is
     * called, in a sentence, or undefined. Connectors come from plugins, so a name is checked
     * only once they are all loaded: a typo, or a kind this runtime has no plugin for.
     */
    const misnamed = (): string | undefined => {
      const unknown = (names: readonly string[]) =>
        names.filter((name) => name !== NONE && connectorOf(name) === null);
      const ids = everyConnector()
        .filter((connector) => connector.traits.provision === "api")
        .map((connector) => connector.id);
      const known = `This deployment's kinds are: ${[...ids, NONE].join(", ")}.`;
      const [sandbox] = unknown([config.sandbox]);
      if (sandbox !== undefined) {
        return `AGENTS_SANDBOX is "${sandbox}", which no machine kind on this deployment is called, so threads get no sandbox of their own. ${known}`;
      }
      const kinds = unknown(config.sandboxKinds ?? []);
      if (kinds.length > 0) {
        const quoted = kinds.map((name) => `"${name}"`).join(", ");
        return `AGENTS_SANDBOX_KINDS names ${quoted}, which no machine kind on this deployment is called. ${known}`;
      }
      return undefined;
    };
    // Said once where the deployment starts, as well as to the owner in Settings, Machines.
    if (bb.realm === "app") {
      bb.onStart(() => {
        const said = misnamed();
        if (said !== undefined) bb.log.error(said);
      });
    }
    /** The connectors on offer: the ones the deployment names, else every one that has what it needs. */
    const offered = (): MachineConnector[] =>
      everyConnector()
        // What a person brings is enrolled from the machine, never added from a list.
        .filter((connector) => connector.traits.provision === "api")
        .filter((connector) =>
          connector.id === config.sandbox
            ? true
            : config.sandboxKinds === undefined
              ? connector.lacks?.() === undefined
              : config.sandboxKinds.includes(connector.id) &&
                connector.lacks?.() === undefined,
        );

    const toMachine = (row: MachineRow): UsableMachine => {
      const connector = connectorOf(row.kind);
      // The traits it was made with stand, whatever its connector says now.
      const traits: ConnectorTraits =
        row.traits === null
          ? (connector?.traits ?? DIRECT_SANDBOX)
          : JSON.parse(row.traits);
      const owner = (row.owner ??
        (traits.provision === "enrolled"
          ? `user:${row.owner_id}`
          : "workspace")) as MachineOwner;
      const report =
        row.report === null
          ? undefined
          : (JSON.parse(row.report) as MachineReport);
      return {
        id: row.id,
        name: row.name,
        connector: row.kind,
        kind: row.kind,
        traits,
        owner,
        ...(row.external_id === null ? {} : { externalId: row.external_id }),
        ownerId: row.owner_id === "" ? null : row.owner_id,
        personal:
          rules.neverByDefault({ traits, owner }) && owner.startsWith("user:"),
        realPrograms:
          report?.capabilities.realPrograms ?? connector?.realPrograms ?? true,
        readOnly: row.read_only === 1,
        shared:
          owner === "workspace"
            ? true
            : owner.startsWith("user:") && row.shared === 1,
        ...(report === undefined ? {} : { report }),
        createdAt: row.created_at,
        machineKey: row.machine_key ?? row.id,
        home: row.home,
      };
    };
    const select = `SELECT c.id, c.owner_id, c.kind, c.name, c.machine_key, c.home,
        c.read_only, c.shared, c.created_at, f.external_id, f.traits, f.owner, f.report
      FROM agents_computers c LEFT JOIN machines_facts f ON f.id = c.id`;

    const db = bb.db;
    if (db !== null) {
      /**
       * What this plugin keeps beside a machine's row: the connector's traits as they were, who
       * it belongs to, what its provider calls it, what it reported, and the hash of the token
       * that enrolls its daemon once. Made on first use, so that it needs no migration.
       */
      let made: Promise<void> | undefined;
      const ready = () =>
        (made ??= db
          .batch([
            {
              sql: `CREATE TABLE IF NOT EXISTS machines_facts (id TEXT PRIMARY KEY,
                external_id TEXT, traits TEXT NOT NULL, owner TEXT NOT NULL, report TEXT,
                enroll_hash TEXT, enroll_expires INTEGER) STRICT`,
            },
            {
              sql: `CREATE TABLE IF NOT EXISTS machines_grants (machine_id TEXT NOT NULL,
                thread_id TEXT NOT NULL, granted_by TEXT NOT NULL, created_at INTEGER NOT NULL,
                PRIMARY KEY (machine_id, thread_id)) STRICT`,
            },
            {
              sql: `CREATE TABLE IF NOT EXISTS machines_default (id INTEGER PRIMARY KEY CHECK (id = 1),
                kind TEXT NOT NULL) STRICT`,
            },
            // A choice for each workspace, from before there was one server: chosen again.
            { sql: "DROP TABLE IF EXISTS machines_defaults" },
          ])
          .then(() => {}));
      const rowOf = async (id: string) => {
        await ready();
        return db.get<MachineRow>(`${select} WHERE c.id = ?`, id);
      };
      const forget = async (id: string) => {
        await db.batch([
          { sql: "DELETE FROM agents_computers WHERE id = ?", params: [id] },
          { sql: "DELETE FROM machines_facts WHERE id = ?", params: [id] },
          {
            sql: "DELETE FROM machines_grants WHERE machine_id = ?",
            params: [id],
          },
        ]);
      };
      const freeName = async (wanted: string): Promise<string> => {
        const taken = new Set(
          (
            await db.all<{ name: string }>("SELECT name FROM agents_computers")
          ).map((row) => row.name.toLowerCase()),
        );
        let name = wanted;
        for (let suffix = 2; taken.has(name.toLowerCase()); suffix++)
          name = `${wanted}-${suffix}`;
        return name;
      };
      /** A thread, and the threads above it: a sub-thread works where its parent does. */
      const lineageOf = async (threadId: string) => {
        const thread = await db.get<{
          created_by: string | null;
          parent_id: string | null;
        }>(
          "SELECT created_by, parent_id FROM agents_threads WHERE id = ?",
          threadId,
        );
        if (thread === undefined) return undefined;
        const lineage = [threadId];
        for (
          let parent = thread.parent_id;
          parent !== null && lineage.length < 10;
        ) {
          lineage.push(parent);
          const above = await db.get<{ parent_id: string | null }>(
            "SELECT parent_id FROM agents_threads WHERE id = ?",
            parent,
          );
          parent = above?.parent_id ?? null;
        }
        return { ...thread, lineage };
      };

      /** The connector threads get their own sandbox from: the owner's choice, or ours. */
      const defaultOf = async (): Promise<string> => {
        await ready();
        const chosen = await db.get<{ kind: string }>(
          "SELECT kind FROM machines_default",
        );
        // A choice whose connector the deployment no longer offers is no choice.
        return chosen !== undefined &&
          (chosen.kind === NONE || givesAThreadOne(chosen.kind))
          ? chosen.kind
          : config.sandbox;
      };
      /** Whether a kind is one a thread with no machine can be given: built in, or started. */
      const givesAThreadOne = (kind: string): boolean =>
        connectorOf(kind) !== null;

      bb.implement(machines.kinds, async () => {
        const kinds: MachineKind[] = offered().map((connector) => ({
          id: connector.id,
          label: connector.label,
          description: connector.description,
          traits: connector.traits,
          // What `create` refuses is said here, so that nobody is offered it.
          addable: connector.perThread !== true,
        }));
        const wrong = misnamed();
        return {
          kinds,
          default: await defaultOf(),
          deploymentDefault: config.sandbox,
          ...(wrong === undefined ? {} : { misnamed: wrong }),
        };
      });

      // The owner's alone, which the contract says (`allow`).
      bb.implement(machines.setDefault, async ({ kind }, { caller }) => {
        if (caller.door === "agent") {
          throw new OpError(
            "forbidden",
            "Only a person chooses where threads get a sandbox",
          );
        }
        await ready();
        if (kind === null) {
          await db.run("DELETE FROM machines_default");
        } else {
          if (kind !== NONE && !givesAThreadOne(kind)) {
            fail(
              "invalid",
              `"${kind}" does not start a sandbox for a thread here. Choose one of the kinds a thread can start, or "${NONE}".`,
            );
          }
          await db.run(
            `INSERT INTO machines_default (id, kind) VALUES (1, ?)
               ON CONFLICT (id) DO UPDATE SET kind = excluded.kind`,
            kind,
          );
        }
        bb.changed(machines.kinds);
        return { default: await defaultOf() };
      });

      /**
       * The connectors whose computers are held by another app, which pairs them and looks
       * after them on its own page: here they are only listed.
       */
      const holders = () =>
        everyConnector().flatMap((connector) =>
          connector.held !== undefined
            ? [
                {
                  id: connector.id,
                  traits: connector.traits,
                  held: connector.held,
                },
              ]
            : [],
        );
      const nameOf = async (member: string) =>
        (await bb.person(member))?.name ?? member;
      /** A held computer as Agents puts a machine to people. */
      const heldMachine = async (
        holder: { id: string; traits: ConnectorTraits },
        one: HeldComputer,
      ): Promise<Machine> => ({
        id: `${holder.id}:${one.key}`,
        name: one.name,
        connector: holder.id,
        kind: holder.id,
        traits: holder.traits,
        owner: `user:${one.owner}`,
        ownerId: one.owner,
        personal: rules.neverByDefault({
          traits: holder.traits,
          owner: `user:${one.owner}`,
        }),
        realPrograms: true,
        readOnly: one.readOnly,
        shared: one.shared,
        online: one.online,
        ...(one.off === undefined ? {} : { off: one.off }),
        ...(one.platform === null || one.home === null
          ? {}
          : {
              report: {
                platform: one.platform,
                arch: one.arch ?? "unknown",
                home: one.home,
                capabilities: {
                  realPrograms: true,
                  pty: one.terminals,
                  ports: false,
                  screen: false,
                  browser: false,
                },
              },
            }),
        ...(one.daemon === null ? {} : { daemon: one.daemon }),
        sharedWith: await Promise.all(
          one.sharedWith.map(async (id) => ({ id, name: await nameOf(id) })),
        ),
        sharing: one.sharing,
        createdAt: one.createdAt,
      });
      bb.implement(machines.list, async (_input, { caller }) => {
        await ready();
        const rows = await db.all<MachineRow>(
          `${select} ORDER BY c.created_at`,
        );
        const listed = rows.map(toMachine).filter((machine) =>
          // The server's machines and what people share; a person's own.
          machine.owner.startsWith("user:")
            ? machine.ownerId === caller.user || machine.shared
            : machine.owner === "workspace",
        );
        // And the computers held elsewhere that they may see: their own and those shared with them.
        const held: Machine[] = [];
        if (caller.user !== null) {
          for (const holder of holders()) {
            for (const one of await holder.held.list(caller.user)) {
              held.push(await heldMachine(holder, one));
            }
          }
        }
        return {
          machines: [...(await Promise.all(listed.map(shown))), ...held],
        };
      });

      /** Make a machine's row, with what the rules will go by. */
      const record = async (
        connector: MachineConnector,
        about: { ownerId: string; name: string; owner: MachineOwner },
        thread: string | null,
      ): Promise<string> => {
        await ready();
        const id = randomId("mch");
        await db.batch([
          {
            sql: `INSERT INTO agents_computers (id, owner_id, kind, name, platform, hostname,
                    machine_key, read_only, shared, added_by_thread, created_at)
                  VALUES (?, ?, ?, ?, 'linux', '', ?, 0, ?, ?, ?)`,
            params: [
              id,
              about.ownerId,
              connector.id,
              about.name,
              id,
              about.owner === "workspace" ? 1 : 0,
              thread,
              bb.now(),
            ],
          },
          {
            sql: "INSERT INTO machines_facts (id, traits, owner) VALUES (?, ?, ?)",
            params: [id, JSON.stringify(connector.traits), about.owner],
          },
        ]);
        return id;
      };

      bb.implement(machines.create, async (input, { caller }) => {
        if (caller.user === null) {
          throw new OpError("forbidden", "A machine is added by a person");
        }
        const connector = offered().find((one) => one.id === input.kind);
        if (connector === undefined)
          return fail("invalid", `This deployment offers no "${input.kind}"`);
        if (connector.perThread === true) {
          fail(
            "invalid",
            `${connector.label} is one thread's alone: every thread already has its own.`,
          );
        }
        const base =
          (input.name ?? connector.id).trim().replace(/\s+/g, "-") ||
          connector.id;
        const about = {
          ownerId: caller.user,
          name: await freeName(base),
          owner: "workspace" as const,
        };
        const id = await record(connector, about, caller.thread);
        bb.changed(machines.list);
        return shown(toMachine((await rowOf(id))!));
      });

      bb.implement(machines.run, async (input, { signal }) => {
        const row = await rowOf(input.machineId);
        const machine = row === undefined ? undefined : toMachine(row);
        if (machine === undefined)
          return fail("not_found", "There is no such machine");
        // A computer of someone who is no longer a member is not run on.
        const member =
          !machine.owner.startsWith("user:") ||
          (machine.ownerId !== null &&
            (await isMember(db as never, machine.ownerId)));
        if (!member) return fail("not_found", "There is no such machine");
        if (machine.readOnly)
          return fail("conflict", `${machine.name} is read-only`);
        if (!machine.realPrograms)
          return fail("unavailable", `${machine.name} cannot run commands`);
        const connector = connectorOf(machine.connector);
        const sandbox =
          connector !== null && connector.perThread !== true
            ? connector.open(machine.machineKey, null, {
                name: machine.name,
                home: machine.home,
              })
            : undefined;
        if (sandbox === undefined)
          return fail("unavailable", `${machine.name} cannot be reached`);
        const outcome = await sandbox.exec(input.command, {
          cwd: input.cwd ?? sandbox.home,
          timeoutMs: Math.min(
            input.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
            MAX_EXEC_TIMEOUT_MS,
          ),
          signal,
        });
        await sandbox.flush();
        return {
          exitCode: outcome.exitCode,
          output: outcome.output,
          timedOut: outcome.timedOut === true,
        };
      });

      /** Delete a machine at its provider, then everything the app knows of it. */
      const remove = async (machine: UsableMachine) => {
        const connector = connectorOf(machine.connector);
        if (machine.traits.lifecycle === "managed" && connector !== null) {
          // The machine first, while nothing else is lost yet. If its provider cannot be reached
          // the record is left, so that it can be tried again instead of paying for a machine
          // nobody can find.
          try {
            await connector.open(machine.machineKey, null)?.destroy?.();
          } catch (error) {
            fail(
              "unavailable",
              `The machine could not be deleted at its provider, so nothing was: ${reason(error)}`,
            );
          }
        }
        await forget(machine.id);
        bb.changed(machines.list);
      };

      bb.implement(machines.delete, async ({ machineId }, { caller }) => {
        const row = await rowOf(machineId);
        const machine = row === undefined ? undefined : toMachine(row);
        // A thread's own sandbox is the thread's to delete, and that of whoever is cleaning up
        // after the thread. Any other machine is its people's.
        const ofThread =
          machine !== undefined &&
          caller.thread !== null &&
          rules.endsWithThread(machine, caller.thread);
        // Somebody else's unshared computer is not theirs to know of.
        const known =
          machine !== undefined &&
          caller.user !== null &&
          (!machine.owner.startsWith("user:") ||
            machine.ownerId === caller.user ||
            machine.shared);
        if (machine === undefined || (!known && !ofThread)) {
          return fail("not_found", "There is no such machine");
        }
        // Whoever added a machine may remove it, and so may the owner.
        if (
          !ofThread &&
          caller.role === "member" &&
          row!.owner_id !== caller.user
        ) {
          throw new OpError(
            "forbidden",
            "Only whoever added a machine, or the owner, can delete it",
          );
        }
        await remove(machine);
        return { ok: true as const };
      });

      /** Every machine a thread could name, and for each whether it may use it now. */
      const reach = async (threadId: string) => {
        const thread = await lineageOf(threadId);
        if (thread === undefined) return undefined;
        await ready();
        const rows = await db.all<MachineRow>(
          `${select} ORDER BY c.created_at`,
        );
        const granted = new Set(
          (
            await db.all<{ machine_id: string }>(
              `SELECT machine_id FROM machines_grants WHERE thread_id IN (${thread.lineage.map(() => "?").join(", ")})`,
              ...thread.lineage,
            )
          ).map((row) => row.machine_id),
        );
        const usable: UsableMachine[] = [];
        const askable: UsableMachine[] = [];
        for (const machine of rows.map(toMachine)) {
          if (machine.owner === "workspace") usable.push(machine);
          else if (machine.owner.startsWith("thread:")) {
            // A thread's own sandbox serves it and the threads it starts, and nobody else.
            if (thread.lineage.includes(machine.owner.slice("thread:".length)))
              usable.push(machine);
          } else if (machine.ownerId === thread.created_by) {
            // A person's machines serve the threads they start.
            usable.push(machine);
          } else if (machine.ownerId !== null) {
            // Sharing, and being asked, end when its owner is no longer a member, whatever the
            // record still says.
            if (!(await isMember(db as never, machine.ownerId))) continue;
            if (machine.shared || granted.has(machine.id)) usable.push(machine);
            else askable.push(machine);
          }
        }
        return { thread, usable, askable };
      };

      bb.implement(machines.usable, async ({ threadId }) => {
        let found = await reach(threadId);
        if (found === undefined) return { machines: [] };
        const { thread } = found;
        const chosen = await defaultOf();
        const fallback = chosen === NONE ? null : connectorOf(chosen);
        if (fallback !== null && fallback.startersMachines !== undefined) {
          // The computers its starter may use, held elsewhere, before what the app keeps.
          const theirs =
            thread.created_by === null
              ? []
              : await fallback
                  .startersMachines(thread.created_by)
                  .catch(() => []);
          // The first that is not off is where its starter works by default.
          const given = theirs.find((one) => one.off === undefined);
          return {
            machines: [
              ...theirs.map((one): UsableMachine => ({
                id: `${fallback.id}:${one.key}`,
                name: one.name,
                connector: fallback.id,
                kind: fallback.id,
                traits: fallback.traits,
                owner: `user:${one.owner}`,
                ownerId: one.owner,
                personal: rules.neverByDefault({
                  traits: fallback.traits,
                  owner: `user:${one.owner}`,
                }),
                realPrograms: fallback.realPrograms,
                readOnly: one.readOnly,
                shared: one.shared,
                online: one.online,
                ...(one.off === undefined ? {} : { off: one.off }),
                createdAt: 0,
                machineKey: one.key,
                home: one.home,
                // Where its starter works by default, and so this thread.
                ...(one === given ? { given: true } : {}),
              })),
              ...found.usable,
            ],
          };
        }
        const own: UsableMachine[] = [];
        const has = found.usable.some((one) => !one.owner.startsWith("user:"));
        if (!has && fallback !== null) {
          if (fallback.perThread !== true) {
            // A server with no machine its threads could use is given one, which they share. It
            // has one id, so that two threads asking at once get the same one.
            const id = SHARED_MACHINE;
            await db.batch([
              {
                sql: `INSERT OR IGNORE INTO agents_computers (id, owner_id, kind, name, platform,
                        hostname, machine_key, read_only, shared, created_at)
                      VALUES (?, ?, ?, 'machine', 'linux', '', ?, 0, 1, ?)`,
                params: [
                  id,
                  thread.created_by ?? "",
                  fallback.id,
                  id,
                  bb.now(),
                ],
              },
              {
                sql: "INSERT OR IGNORE INTO machines_facts (id, traits, owner) VALUES (?, ?, 'workspace')",
                params: [id, JSON.stringify(fallback.traits)],
              },
            ]);
            found = (await reach(threadId))!;
          } else {
            // A kind that keeps its files with one thread: each thread has its own.
            own.push({
              id: `own:${threadId}`,
              name: "shell",
              connector: fallback.id,
              kind: fallback.id,
              traits: fallback.traits,
              owner: `thread:${threadId}`,
              ownerId: null,
              personal: false,
              realPrograms: fallback.realPrograms,
              readOnly: false,
              shared: false,
              createdAt: 0,
              machineKey: threadId,
              home: null,
            });
          }
        }
        // What the app made comes before what a person brought.
        return {
          machines: [
            ...own,
            ...found.usable.filter((one) => !one.owner.startsWith("user:")),
            ...found.usable.filter((one) => one.owner.startsWith("user:")),
          ],
        };
      });

      bb.implement(machines.overview, async ({ threadId }) => {
        const found = await reach(threadId);
        if (found === undefined) return { machines: [] };
        const { machines: usable } = await bb.call(machines.usable, {
          threadId,
        });
        // Who is working where: what the other live threads have on their lists.
        const others = await db.all<{ id: string; title: string }>(
          `SELECT id, title FROM agents_threads WHERE archived_at IS NULL
              AND id != ? ORDER BY updated_at DESC LIMIT ${MAX_THREADS_ASKED}`,
          threadId,
        );
        // A thread is named here, with where it works, only if everyone who reads the thread
        // that asks may read it: a private thread's title and folders stay out of the others.
        const named: typeof others = [];
        for (const other of others) {
          if (await readableFrom(db as never, other.id, threadId))
            named.push(other);
        }
        const working = new Map<string, ListedMachine["working"]>();
        await Promise.all(
          named.map(async (other) => {
            const list = await bb
              .call(resources.list, { threadId: other.id })
              .then((result) => result.resources)
              .catch(() => []);
            const where = new Map<string, string[]>();
            for (const resource of list) {
              const data = resource.data as {
                machine?: unknown;
                path?: unknown;
              } | null;
              if (!["folder", "worktree", "repository"].includes(resource.kind))
                continue;
              if (typeof data?.machine !== "string") continue;
              const path =
                typeof data.path === "string" ? data.path : resource.title;
              where.set(data.machine, [
                ...(where.get(data.machine) ?? []),
                path,
              ]);
            }
            for (const [name, paths] of where) {
              const key = name.toLowerCase();
              working.set(key, [
                ...(working.get(key) ?? []),
                { thread: other.id, title: other.title, where: paths },
              ]);
            }
          }),
        );
        const listed = async (
          machine: UsableMachine,
          may: boolean,
        ): Promise<ListedMachine> => ({
          id: machine.id,
          name: machine.name,
          connector: connectorOf(machine.connector)?.label ?? machine.connector,
          traits: rules.inWords(machine.traits),
          up: null,
          own: machine.owner === `thread:${threadId}`,
          usable: may,
          working: working.get(machine.name.toLowerCase()) ?? [],
        });
        return {
          machines: [
            ...(await Promise.all(
              usable.map((machine) => listed(machine, true)),
            )),
            ...(await Promise.all(
              found.askable.map((machine) => listed(machine, false)),
            )),
          ],
        };
      });

      bb.implement(
        machines.grant,
        async ({ threadId, computer, by, allow }) => {
          const found = await reach(threadId);
          const machine = savedIn(
            [...(found?.askable ?? []), ...(found?.usable ?? [])],
            computer,
          );
          if (machine === undefined) return { ok: false, gone: true };
          // Only the person a machine belongs to says who else works on it.
          if (!rules.hasAPersonToAsk(machine) || machine.ownerId !== by) {
            return { ok: false };
          }
          if (allow) {
            await db.run(
              `INSERT OR IGNORE INTO machines_grants (machine_id, thread_id, granted_by, created_at)
             VALUES (?, ?, ?, ?)`,
              machine.id,
              threadId,
              by,
              bb.now(),
            );
          }
          return { ok: true };
        },
      );
    }

    bb.add(timeline.row, {
      kind: ANSWERED,
      render: (data) => {
        const answered = data as { machine: string; allowed: boolean };
        return {
          title: answered.allowed
            ? `Allowed onto ${answered.machine}`
            : `Not allowed onto ${answered.machine} for now`,
          status: "done",
        };
      },
    });

    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const threadId = thread.id;

    /** The machines built so far, by machine id. Cheap to build; nothing starts until used. */
    const sandboxes = new Map<string, Sandbox>();
    let known: { at: number; machines: UsableMachine[] } | undefined;
    const usable = async (fresh = false): Promise<UsableMachine[]> => {
      if (
        !fresh &&
        known !== undefined &&
        bb.now() - known.at < USABLE_FOR_MS
      ) {
        return known.machines;
      }
      const { machines: list } = await bb.call(machines.usable, { threadId });
      known = { at: bb.now(), machines: list };
      return list;
    };
    const sandboxOf = (machine: UsableMachine): Sandbox | undefined => {
      const built = sandboxes.get(machine.id);
      if (built !== undefined) return built;
      const about = { name: machine.name, home: machine.home };
      const connector = connectorOf(machine.connector);
      const sandbox = connector?.open(machine.machineKey, bb.actor, about);
      if (sandbox !== undefined) sandboxes.set(machine.id, sandbox);
      return sandbox;
    };
    /**
     * The machine as this thread works on it: with what its owner and the server stored put
     * in place, where the machine's traits say stored credentials go, and with stored values
     * masked in what comes back. Without the credentials plugin it is the machine as it is.
     */
    const credentialFiles = thread.doc(CredentialFilesDoc);
    const dressed = new Map<string, { bare: Sandbox; sandbox: Sandbox }>();
    const reached = (machine: UsableMachine): Sandbox | undefined => {
      const bare = sandboxOf(machine);
      if (bare === undefined || bb.pick(credentials.forThread) === null)
        return bare;
      const made = dressed.get(machine.id);
      if (made !== undefined && made.bare === bare) return made.sandbox;
      const { id, name, traits, owner } = machine;
      const sandbox = withCredentials(bare, {
        give: async () =>
          (await bb.pick(credentials.forThread)?.({
            id,
            name,
            traits,
            owner,
          })) ?? {
            env: {},
            files: [],
          },
        mask: async () => bb.pick(credentials.mask)?.(threadId),
        written: {
          get: async () => ({
            ...((await credentialFiles.get()).written[id] ?? {}),
          }),
          set: (next) =>
            credentialFiles.update((state) => {
              state.written[id] = next;
            }),
        },
        chmod: machine.realPrograms,
        warn: (message, error) =>
          bb.log.warn(message, { machine: name, reason: reason(error) }),
      });
      dressed.set(machine.id, { bare, sandbox });
      return sandbox;
    };
    const current = thread.doc(CurrentDoc);
    const requests = thread.doc(RequestsDoc);

    const settle = async (machine: UsableMachine, cwd: string | null) => {
      await current.update((settled) => {
        settled.machineId = machine.id;
        settled.cwd = cwd;
        settled.name = machine.name;
        settled.ownerId = machine.ownerId;
      });
      // The file tools resolve relative paths against the conversation's directory.
      const harness = await bb.harness();
      if (harness !== null)
        await (await harness.root(context)).configure({ cwd }, context);
    };

    /**
     * The machine this thread settled on, when it can no longer use it: its id, its name when
     * last seen, and why. `removed` where it was the thread's starter's own (it was unpaired or
     * removed); `unshared` where it was somebody else's, who no longer shares it with them, or
     * removed it. Null while it settled on none, or can use the one it did.
     */
    const lost = async (): Promise<LostMachine | null> => {
      const settled = await current.get();
      if (settled.machineId === null) return null;
      const id = settled.machineId;
      if ((await usable()).some((one) => one.id === id)) return null;
      const starter = (await thread.info()).createdBy;
      const theirs = starter !== null && (settled.ownerId ?? null) === starter;
      return {
        id,
        name: settled.name ?? null,
        reason: theirs ? "removed" : "unshared",
      };
    };
    /** What a call is answered with on a thread whose machine is lost: it did not run. */
    const lostWords = async (gone: LostMachine | null): Promise<string> =>
      `Nothing ran. ${await lostWhy(gone)}`;
    /** Which machine a thread lost, and why, in words for the model to pass on. */
    const lostWhy = async (gone: LostMachine | null): Promise<string> => {
      const starter = (await thread.info()).createdBy;
      const who =
        (starter === null ? undefined : (await bb.person(starter))?.name) ??
        "the person who started it";
      const which =
        gone?.name == null ? "the computer it was put on" : `"${gone.name}"`;
      const why =
        gone?.reason === "removed"
          ? `which is no longer among ${who}'s computers: it was removed`
          : `which is no longer shared with ${who}`;
      return `This thread works on ${which}, ${why}. A thread does not move to another computer by itself: tell the person, who can have it shared or paired again, or start a thread on another.`;
    };

    /**
     * The machine a call is for, ready to be worked on, or why there is none. Named, it is that
     * one. Otherwise it is the one the thread settled on, else the first that may be picked
     * without being named: a machine with someone's things on it is never meant by default.
     * `start` is for a call that is about to do something: where nothing was settled on and the
     * deployment starts sandboxes, the thread is given one of its own.
     */
    const resolve = async (
      asked: string | SavedComputer | undefined,
      start = false,
      took?: (step: "list" | "own") => void,
    ): Promise<Target | string> => {
      // Something saved is found by its id; a name, by the name.
      const saved = typeof asked === "object" ? asked : undefined;
      const name = typeof asked === "object" ? asked.name : asked;
      const named =
        saved !== undefined || (name !== undefined && name.trim() !== "");
      const sought: SavedComputer = saved ?? { name: name ?? "" };
      const told = known;
      let list = await usable();
      // A machine named that was not there a moment ago may have been paired or shared since:
      // look again before saying there is none.
      if (named && savedIn(list, sought) === undefined) {
        list = await usable(true);
      }
      took?.("list");
      /** Whether the list was asked for just now, and not what was said a moment ago. */
      let fresh = known !== told;
      const settled = await current.get();
      // The machine the thread settled on is the one it works on, or none: when it is no
      // longer this thread's to use, nothing runs, and nothing moves to another by itself.
      if (
        !named &&
        settled.machineId !== null &&
        !list.some((one) => one.id === settled.machineId)
      ) {
        if (!fresh) {
          list = await usable(true);
          fresh = true;
        }
        if (!list.some((one) => one.id === settled.machineId))
          return lostWords(await lost());
      }
      let machine: UsableMachine | undefined;
      took?.("own");
      // None, or only one that is off, which is never meant by default. One paired or shared a
      // moment ago is looked for before saying so.
      if (!named && settled.machineId === null && workable(list).length === 0) {
        if (!fresh) {
          list = await usable(true);
          fresh = true;
        }
        if (workable(list).length === 0) return NO_MACHINE;
      }
      const settledNow = named ? settled : await current.get();
      if (named) {
        machine = savedIn(list, sought);
        if (machine === undefined) {
          if (saved !== undefined) return noLonger(saved.name);
          return list.length === 0
            ? `There is no machine called "${name}" that this thread may use, and it has no other.`
            : `There is no machine called "${name}". The machines you can use: ${list.map((one) => one.name).join(", ")}.`;
        }
      } else {
        machine = workingOf(list, settledNow.machineId);
        if (machine === undefined) {
          return `Say which machine to use: ${list.map((one) => one.name).join(", ")}. A machine with someone's things on it is only used when it is named.`;
        }
        // The first a thread works on stays its machine, whatever comes on its list later.
        const { id, name: now, ownerId } = machine;
        if (start && settledNow.machineId === null) {
          await current.update((settled) => {
            if (settled.machineId !== null) return;
            settled.machineId = id;
            settled.name = now;
            settled.ownerId = ownerId;
          });
        } else if (settledNow.machineId === id && settledNow.name !== now) {
          // Renamed since: it is said by the name it has now, once it is gone too.
          await current.update((settled) => {
            if (settled.machineId === id) settled.name = now;
          });
        }
      }
      if (rules.checkedEveryUse(machine) && !fresh) {
        // A machine with someone's things on it is asked about every time it is used, not
        // every few seconds: when its owner stops sharing it, that holds from the next call.
        const id = machine.id;
        const was = machine;
        machine = (await usable(true)).find((one) => one.id === id);
        if (machine === undefined) {
          if (!named && settledNow.machineId === id)
            return lostWords(await lost());
          return noLonger(name ?? was.name);
        }
      }
      const sandbox = reached(machine);
      if (sandbox === undefined) {
        return `The machine "${machine.name}" cannot be reached: this deployment no longer offers its kind.`;
      }
      // A machine a call named may hold the pictures a reply shows (panels' `keepPictures`).
      if (named && start) panels?.named(machine.id);
      const cwd =
        machine.id === settledNow.machineId && settledNow.cwd !== null
          ? settledNow.cwd
          : sandbox.home;
      return { machine, sandbox, cwd };
    };

    let panels: ReturnType<typeof implementPanels> | undefined;
    // For work that outlasts a call, such as a look at a command left running.
    bb.add(machines.target, async (name, signal) => {
      const target = await unlessStopped(resolve(name, true), signal);
      await panels?.written();
      return target;
    });
    bb.implement(machines.find, async ({ computer }) => {
      const target = await resolve(computer, false);
      if (typeof target === "string") return fail("unavailable", target);
      const { id, name, readOnly } = target.machine;
      return { id, name, readOnly };
    });

    bb.add(threadHost.environment, async ({ cwd }) => {
      const target = await resolve(undefined);
      if (typeof target === "string") return undefined;
      return new MachineEnv({ ...target, cwd: cwd ?? target.cwd });
    });

    /**
     * A file read is sent whole up to the cap (`output-cap.ts`), and past it its start and end,
     * with the lines left out between them to read next. The file is where all of it is.
     */
    const capRead = <R extends ToolExecutionResult>(
      result: R,
      args: Record<string, unknown>,
    ): R => {
      const output = result.output;
      if (output === undefined || !output.some((item) => item.type === "text"))
        return result;
      const path = typeof args.path === "string" ? args.path : "the file";
      const first =
        typeof args.offset === "number" && args.offset > 1
          ? Math.trunc(args.offset)
          : 1;
      return {
        ...result,
        output: output.map((item) =>
          item.type === "text"
            ? { ...item, text: capText(item.text, cutFromRead(path, first)) }
            : item,
        ),
      };
    };

    /** Give a tool a `machine` argument, and run the call on the machine it names. */
    const onMachine = (tool: ToolRegistration) =>
      wrapTool(tool, (inner) => ({
        ...inner,
        ...(inner.name === "read" ? { description: READ_DESCRIPTION } : {}),
        // The tool's own JSON Schema with one more property: its `required` and the rest stand.
        // (pi-durable's tools are built with pi-schema, whose optional properties TypeBox's
        // `Type.Object` would take for required ones.)
        parameters: {
          ...inner.parameters,
          properties: {
            ...(inner.parameters as { properties?: Record<string, unknown> })
              .properties,
            machine: MACHINE_PARAMETER,
          },
        } as typeof inner.parameters,
        // The inner tool checks the shape of its own arguments; ours is taken off before it sees them.
        prepareArguments: undefined,
        execute: async (args, api, c) => {
          const { machine, ...rest } = args as Record<string, unknown> & {
            machine?: string;
          };
          // Making a machine ready can take a while: a sandbox is started or woken, and its
          // daemon dials in. A run that is stopped meanwhile does not wait for that, and its
          // call does nothing on the machine once it is there. The sandbox goes on starting and
          // is the thread's own: the next call finds it, or waits for the same one.
          const signal = c.abortSignal;
          const asked = bb.now();
          const target = await unlessStopped(resolve(machine, true), signal);
          const found = bb.now();
          stopIfAborted(signal);
          if (typeof target === "string") return refused(target) as never;
          const away = offline(target.machine);
          if (away !== undefined) return refused(away) as never;
          if (target.machine.readOnly && inner.name !== "read") {
            return refused(
              `${target.machine.name} is read-only: nothing can be changed there.`,
            ) as never;
          }
          const named = typeof machine === "string" && machine.trim() !== "";
          try {
            // A call for the machine the thread is working on keeps the directory it works in.
            const env =
              named || api.env === undefined ? new MachineEnv(target) : api.env;
            // A picture is made smaller on the machine, where that is cheap, before the
            // thread keeps it for good; `read` does anything else.
            const image =
              inner.name === "read"
                ? await readPreparedImage(rest, env, target.sandbox, api, c)
                : undefined;
            if (image !== undefined) return image;
            const result = await inner.execute(
              rest as never,
              env === api.env ? api : { ...api, env },
              c,
            );
            return inner.name === "read" && result.kind === undefined
              ? capRead(result, rest)
              : result;
          } finally {
            // What a call cost besides the work itself: finding its machine, then the trip there.
            bb.log.info("call on a machine", {
              thread: threadId,
              tool: inner.name,
              machine: target.machine.id,
              find: found - asked,
              run: bb.now() - found,
            });
          }
        },
      }));

    /**
     * Where the thread's creator has no machine, and none would be started at the first call,
     * the tools that need one are not offered to the model, and the section says why. Only the
     * creator makes a thread act, so the machine is theirs to use whenever there is one.
     */
    bb.add(threadHost.withheld, {
      list: async () => {
        // Asked afresh, and not kept: what a call finds is looked up on its own.
        const { machines: list } = await bb.call(machines.usable, { threadId });
        const settled = await current.get();
        // A thread whose machine is gone keeps its tools: a call says why nothing ran.
        if (settled.machineId !== null || workingOf(list, null) !== undefined)
          return [];
        return (await thread.tools())
          .map((tool) => tool.name)
          .filter((name) => NEEDS_A_MACHINE.has(name));
      },
    });

    bb.agent.extend(
      defineExtension({
        name: "machines",
        sections: [
          section("machines", async () => {
            const list = await usable().catch(() => []);
            const gone = await lost().catch(() => null);
            const LOST = gone === null ? "" : `${await lostWhy(gone)} `;
            const TOOL =
              "The `machines` tool lists machines and who is working where on them, settles on one (`use`), and asks a person for a computer of theirs (`request`).";
            // What the web app does with `![](path)` (`@bb-box/agents-client/pages`' `pages.link`, `readMedia`).
            const PICTURES =
              "To show people a picture that is a file on the machine you are working on (a screenshot, a chart you saved), write it in your reply as a Markdown image with its absolute path, on a line of its own: `![what it shows](/path/to/shot.png)`. PNG, JPEG, GIF and WebP files up to 10 MB are drawn in the conversation. The picture is kept with the thread as it is when you reply, so make it before you name it, and give a later version a new file name.";
            if (list.length === 0 && gone !== null) return `${LOST}${TOOL}`;
            const settled = await current.get();
            if (settled.machineId === null && workable(list).length === 0) {
              // Off ones are said, so that the agent can say why nothing runs there.
              const off = list.flatMap((one) =>
                one.off === undefined ? [] : [one.off],
              );
              return `You have no machine to work on, so the file and shell tools are not offered. Answer in words, and say so if a task needs one: the person who started this thread can pair a computer of their own in the Machines app, or have one shared with them, and this thread then works on it.${off.map((words) => ` ${words}`).join("")} ${TOOL}`;
            }
            const working = workingOf(list, settled.machineId);
            const lines = list.map((machine) => {
              const sandbox = sandboxOf(machine);
              const notes = [
                rules.endsWithThread(machine, threadId)
                  ? "this thread's own machine, stopped and deleted with the thread"
                  : rules.neverByDefault(machine) && machine.id === working?.id
                    ? "a person's own computer, the one this thread works on"
                    : rules.neverByDefault(machine)
                      ? "a person's own computer: use it only when it is named, by a person or by what you remember about where their work lives"
                      : machine.owner === "workspace"
                        ? "a machine of this workspace, which other threads may be using too"
                        : "a machine of the thread that started this one",
                rules.advice(machine.traits),
                machine.realPrograms
                  ? "has real programs"
                  : "a lightweight shell: the usual text tools work (ls, cat, grep, sed, awk, jq, find, curl), but there are no real programs such as git, package managers or compilers. If a task needs one of those, say so instead of working around it",
                ...(machine.readOnly ? ["read-only"] : []),
                ...(machine.off === undefined
                  ? []
                  : [`nothing runs there: ${machine.off.replace(/\.$/, "")}`]),
                ...(sandbox === undefined ? [] : [`home ${sandbox.home}`]),
              ];
              return `- ${machine.name}: ${notes.join("; ")}.`;
            });
            return [
              "The file and shell tools (read, write, edit, bash) run on a machine. The machines you can use:",
              ...lines,
              working === undefined
                ? `${LOST}None of them is used unless you name it: pass \`machine\` on each call.`
                : list.length === 1
                  ? `Calls run on ${working.name}.`
                  : `Calls run on ${working.name} unless you pass \`machine\` to name another.`,
              ...(settled.cwd === null
                ? []
                : [`You are working in ${settled.cwd}.`]),
              TOOL,
              PICTURES,
            ].join("\n");
          }),
        ],
        hooks: [
          hook(GenerationTask, {
            // The pictures a reply shows (`PICTURES`) are kept with the thread as they are now:
            // the machine may be stopped or gone when somebody reads it. After the reply, and
            // never in its way.
            afterResponse(message) {
              const text = message.content
                .flatMap((part) => (part.type === "text" ? [part.text] : []))
                .join("\n");
              if (!text.includes("![")) return;
              bb.background(async () => {
                await panels?.keepPictures(text).catch((error: unknown) =>
                  bb.log.info("a reply's pictures were not kept", {
                    thread: threadId,
                    reason: String(error),
                  }),
                );
              });
            },
          }),
        ],
        tools: [
          defineTool({
            name: "machines",
            description:
              "Look at and manage the machines you work on. `list`: every machine you may use or ask for, its traits, whether it is up, and who else is working where on it. `use`: settle on one, by name. `release`: stop using one. `request`: ask the owner of a computer you may not use, with a reason.",
            parameters: Type.Object({
              action: Type.Union(
                ["list", "use", "release", "request"].map((id) =>
                  Type.Literal(id),
                ),
              ),
              name: Type.Optional(Type.String({ description: "The machine" })),
              reason: Type.Optional(
                Type.String({ description: "For request: why you need it" }),
              ),
            }),
            execute: async (args) => {
              const input = args as Record<string, unknown>;
              const action = actions[String(input.action)];
              if (action === undefined)
                return refused(`There is no action "${String(input.action)}".`);
              return said(await action(input));
            },
          }),
          defineTool({
            name: SAVE_ATTACHMENT_TOOL,
            // Described to the model only once it loads it (`load_tools`).
            deferred: true,
            description:
              "Put a file a person attached to a message onto a machine, so that you can open it there. `id` is the file's id, as the note with the message gives it. It is written to the machine you are working on, under the machine's home in `.bb-box/attachments/<id>/` with its own name, unless `path` says where; the answer is the path it was written to. " +
              "You cannot look at a file such as a video, a PDF or an archive directly: save it, then read it with the programs the machine has (ffmpeg or ffprobe for a video's frames and details, pdftotext, unzip and so on).",
            parameters: Type.Object({
              id: Type.String({ description: "The attached file's id" }),
              path: Type.Optional(
                Type.String({
                  description:
                    "Where to write it: a file's path, absolute or relative to where you are working. Leave it out for the default.",
                }),
              ),
              machine: MACHINE_PARAMETER,
            }),
            // Written again, it is the same file in the same place.
            replay: "safe",
            execute: async (args, _api, c) => {
              const input = args as {
                id?: unknown;
                path?: unknown;
                machine?: unknown;
              };
              const id = typeof input.id === "string" ? input.id.trim() : "";
              const blobs = bb.actor?.blobs;
              const listed =
                blobs === undefined || !MESSAGE_FILE_ID.test(id)
                  ? undefined
                  : (await blobs.list(messageFilePrefix(id)))[0];
              const name =
                listed === undefined
                  ? undefined
                  : messageFileNameOf(id, listed.key);
              if (
                blobs === undefined ||
                listed === undefined ||
                name === undefined
              ) {
                return refused(
                  `There is no attached file with the id "${id.slice(0, 80)}" in this thread. The ids are in the note that came with the message it was attached to.`,
                );
              }
              const signal = c.abortSignal;
              const target = await unlessStopped(
                resolve(
                  typeof input.machine === "string" ? input.machine : undefined,
                  true,
                ),
                signal,
              );
              stopIfAborted(signal);
              if (typeof target === "string") return refused(target);
              const away = offline(target.machine);
              if (away !== undefined) return refused(away);
              if (target.machine.readOnly) {
                return refused(
                  `${target.machine.name} is read-only: nothing can be written there.`,
                );
              }
              const asked =
                typeof input.path === "string" ? input.path.trim() : "";
              const path =
                asked === ""
                  ? `${target.sandbox.home.replace(/\/$/, "")}/.bb-box/attachments/${id}/${attachmentFileName(name)}`
                  : within(target, asked);
              const directory = path.slice(0, path.lastIndexOf("/"));
              try {
                const stored = await blobs.get(listed.key);
                if (stored === undefined)
                  return refused("That file is no longer kept by the server.");
                const bytes = await stored.bytes();
                if (directory !== "") {
                  await target.sandbox.fs.mkdir(directory, { recursive: true });
                }
                await target.sandbox.fs.writeFile(path, bytes);
                await target.sandbox.flush();
              } catch (error) {
                return failed(
                  `"${name}" could not be written to ${target.machine.name}: ${reason(error)}`,
                );
              }
              return said(
                `Saved "${name}" (${listed.contentType ?? "application/octet-stream"}, ${formatFileSize(listed.size)}) on ${target.machine.name} at ${path}`,
              );
            },
          }),
        ],
        wraps: [
          onMachine(createReadTool() as ToolRegistration),
          onMachine(createWriteTool() as ToolRegistration),
          onMachine(createEditTool() as ToolRegistration),
          onMachine(createBashTool() as ToolRegistration),
        ],
      }),
    );

    /** A machine this thread may use, by the name the agent gave. */
    const byName = async (name: unknown): Promise<UsableMachine | string> => {
      if (typeof name !== "string" || name.trim() === "")
        return "Say which machine: pass `name`.";
      const list = await usable(true);
      return (
        list.find(
          (one) => one.name.toLowerCase() === name.trim().toLowerCase(),
        ) ??
        `There is no machine called "${name}" that this thread may use. The ones it may: ${list.map((one) => one.name).join(", ") || "none"}.`
      );
    };

    const actions: Record<
      string,
      (args: Record<string, unknown>) => Promise<string>
    > = {
      list: async () => {
        const { machines: list } = await bb.call(machines.overview, {
          threadId,
        });
        if (list.length === 0) {
          return "There are no computers this thread may use or ask for. A person pairs a computer of their own, or has one shared with them, in the Machines app.";
        }
        return list
          .map((machine) =>
            [
              `- ${machine.name} (${machine.connector}): ${machine.traits}.`,
              machine.up === null
                ? ""
                : machine.up
                  ? " Up."
                  : " Not connected.",
              machine.own ? " This thread's own." : "",
              machine.usable
                ? ""
                : " Somebody's own, not shared with this thread: `request` it.",
              ...machine.working.map(
                (other) =>
                  `\n  - "${other.title}" is working in ${other.where.join(", ")}`,
              ),
            ].join(""),
          )
          .join("\n");
      },
      use: async ({ name }) => {
        const machine = await byName(name);
        if (typeof machine === "string") return machine;
        const target = await resolve(machine.name, true);
        if (typeof target === "string") return target;
        await settle(target.machine, null);
        return `Calls now run on ${machine.name}, starting in ${target.sandbox.home}. ${rules.advice(machine.traits).replace(/^it/, "It")}.`;
      },
      release: async ({ name }) => {
        const machine = await byName(name);
        if (typeof machine === "string") return machine;
        await current.update((settled) => {
          if (settled.machineId !== machine.id) return;
          settled.machineId = null;
          settled.cwd = null;
        });
        // Its terminals were this thread's use of it, and end with that.
        await panels?.releaseTerminals(machine.id);
        return `No longer working on ${machine.name}.`;
      },
      request: async ({ name, reason: why }) => {
        if (typeof name !== "string" || name.trim() === "")
          return "Say which machine: pass `name`.";
        const { machines: list } = await bb.call(machines.overview, {
          threadId,
        });
        const machine = list.find(
          (one) => one.name.toLowerCase() === name.trim().toLowerCase(),
        );
        if (machine === undefined)
          return `There is no machine called "${name}" to ask for.`;
        if (machine.usable)
          return `This thread may already use ${machine.name}: name it on a call.`;
        const id = randomId("mrq");
        await requests.update((state) => {
          for (const [key, asked] of Object.entries(state.requests)) {
            if (
              savedIn([machine], {
                id: asked.machineId,
                name: asked.machine,
              }) !== undefined
            ) {
              delete state.requests[key];
            }
          }
          state.requests[id] = {
            id,
            machineId: machine.id,
            machine: machine.name,
            reason: typeof why === "string" ? why.slice(0, 500) : "",
            createdAt: bb.now(),
          };
        });
        return `Asked the owner of ${machine.name}. Their answer will be reported here; carry on with what does not need it.`;
      },
    };

    bb.add(threadHost.requests, {
      id: "machines",
      list: async (): Promise<PendingRequest[]> =>
        Object.values((await requests.get()).requests)
          .sort((a, b) => a.createdAt - b.createdAt)
          .map((asked) => ({
            id: asked.id,
            plugin: "machines",
            kind: "machine",
            title: `Let this thread work on ${asked.machine}?`,
            ...(asked.reason === "" ? {} : { detail: asked.reason }),
            data: { machine: asked.machine },
            actions: [
              { id: "allow", label: "Allow", tone: "primary" as const },
              { id: "deny", label: "Not now" },
            ],
            answer: machines.answerRequest.name,
            createdAt: asked.createdAt,
          })),
      watch: async (listener) =>
        (await requests.watch?.(listener)) ?? (() => {}),
    });

    bb.implement(
      machines.answerRequest,
      async ({ requestId, action }, { caller }) => {
        const asked = (await requests.get()).requests[requestId];
        if (asked === undefined)
          return fail("not_found", "That request was already answered");
        const allowed = action === "allow";
        const { ok, gone } =
          caller.user === null
            ? { ok: false, gone: false }
            : await bb.call(machines.grant, {
                threadId,
                computer: { id: asked.machineId, name: asked.machine },
                by: caller.user,
                allow: allowed,
              });
        if (gone === true) {
          await requests.update((state) => {
            delete state.requests[requestId];
          });
          return fail("unavailable", noLonger(asked.machine));
        }
        if (!ok)
          throw new OpError(
            "forbidden",
            `Only the owner of ${asked.machine} can answer this`,
          );
        await requests.update((state) => {
          delete state.requests[requestId];
        });
        known = undefined;
        await thread.report({
          kind: ANSWERED,
          data: { machine: asked.machine, allowed },
          note: allowed
            ? `Its owner allowed this thread onto ${asked.machine}. Name it in \`machine\` on a call, or settle on it with the machines tool's \`use\`. It has someone's things on it: look before you touch.`
            : `The owner of ${asked.machine} said not now. Work without it, or say what you could not do.`,
          key: `machines:request:${requestId}`,
        });
        return { ok: true as const };
      },
    );

    const need = async (name: string | undefined): Promise<Target> => {
      // What finding the machine cost a call that waits for it, as one line of the log when it
      // was slow: the list of what the thread may use, a sandbox of its own started where it
      // has none, and the machine seen to be up (its daemon dialled in), started if it is not.
      const began = bb.now();
      let last = began;
      const steps: Record<string, number> = {};
      const target = await resolve(name, true, (step) => {
        const now = bb.now();
        steps[step] = now - last;
        last = now;
      });
      if (bb.now() - began >= SLOW_FIND_MS) {
        bb.log.info("a machine found slowly", {
          thread: threadId,
          ms: bb.now() - began,
          ...steps,
        });
      }
      if (typeof target === "string") fail("unavailable", target);
      // What this use set going (the use written down, the provider told every few minutes)
      // is done before the operation goes on: nothing of it is left to outlive the answer.
      await panels?.written();
      return target as Target;
    };

    /** A machine as it stands, without counting as a use of it. */
    const asItIs = async (name: string | undefined): Promise<Target> => {
      const target = await resolve(name, false);
      if (typeof target === "string") return fail("unavailable", target);
      return target as Target;
    };

    bb.implement(machines.exec, async (input, { signal }) => {
      const target =
        input.wake === false
          ? await asItIs(input.machine)
          : await need(input.machine);
      if (target.machine.readOnly)
        fail("conflict", `${target.machine.name} is read-only`);
      const outcome = await target.sandbox.exec(input.command, {
        cwd: input.cwd ?? target.cwd,
        timeoutMs: Math.min(
          input.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
          MAX_EXEC_TIMEOUT_MS,
        ),
        signal,
        ...(input.env === undefined ? {} : { env: input.env }),
      });
      await target.sandbox.flush();
      return {
        exitCode: outcome.exitCode,
        output: outcome.output,
        timedOut: outcome.timedOut === true,
        machine: target.machine.name,
      };
    });
    // A path that does not start at the root is taken from where the thread is working, as
    // the shell would take it, and never from wherever the server itself happens to run.
    const within = (target: Target, path: string): string => {
      if (path === "~") return target.sandbox.home;
      if (path.startsWith("~/"))
        return `${target.sandbox.home.replace(/\/$/, "")}/${path.slice(2)}`;
      if (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path)) return path;
      return `${target.cwd.replace(/\/$/, "")}/${path}`;
    };
    panels = implementPanels(bb, {
      threadId,
      need,
      asItIs,
      blobs: bb.actor?.blobs,
      usable,
      sandboxOf,
      within,
      mask: async () => bb.pick(credentials.mask)?.(threadId),
      forget: (machineId, deleted) => {
        if (!deleted) return;
        sandboxes.delete(machineId);
        known = undefined;
      },
    });
    bb.implement(machines.writeFile, async (input) => {
      const target = await need(input.machine);
      if (target.machine.readOnly)
        fail("conflict", `${target.machine.name} is read-only`);
      await target.sandbox.fs.writeFile(
        within(target, input.path),
        new TextEncoder().encode(input.text),
      );
      await target.sandbox.flush();
      return { ok: true as const };
    });
    bb.implement(machines.current, async () => {
      const target = await resolve(undefined);
      if (typeof target === "string") {
        return { machine: null, cwd: null, home: null, lost: await lost() };
      }
      return {
        machine: shown(target.machine),
        cwd: target.cwd,
        home: target.sandbox.home,
        lost: null,
      };
    });
    bb.implement(machines.setCurrent, async (input) => {
      const target = await need(input.machine);
      await settle(target.machine, input.cwd ?? null);
      return { ok: true as const };
    });

    // A computer picked for the thread before a message was written (`where.machineId`, by the
    // new thread's picker): the thread is put on it, in the folder picked, before its first
    // message runs, and the message keeps the name it has now. One the person can no longer use
    // refuses the message, in words. Asked by the thread once the message is known to be new
    // and good, so a message sent again or refused moves nothing.
    bb.add(threadHost.place, {
      async bind(where) {
        if (where.machineId === undefined) return where;
        const target = await resolve({
          id: where.machineId,
          name: where.machine ?? where.machineId,
        });
        if (typeof target === "string") return fail("unavailable", target);
        await settle(target.machine, where.path ?? null);
        return { ...where, machine: target.machine.name };
      },
    });
  },
});
