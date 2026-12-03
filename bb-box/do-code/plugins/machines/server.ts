import { definePlugin, doc, fail, OpError, threadHost, threads, timeline } from "@do-code/plugin";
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
} from "@do-code/plugin/agent";
import type { TrustedServerApi } from "@do-code/plugin/trusted";
import {
  formatFileSize,
  MESSAGE_FILE_ID,
  messageFileNameOf,
  messageFilePrefix,
  type PendingRequest,
  SAVE_ATTACHMENT_TOOL,
} from "@do-code/protocol";
import type { Sandbox } from "@do-code/sandbox";
import { isMember, previewAddress, previewStore, readableFrom, readConfig } from "@do-code/server";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
} from "@earendil-works/pi-durable/tools";
import { approvals } from "../approvals/contract.ts";
import { credentials } from "../credentials/contract.ts";
import { resources } from "../resources/contract.ts";
import {
  type Boot,
  type ConnectorTraits,
  fromProvider,
  isDirect,
  isProvisioned,
  type MachineConnector,
  type MachineOwner,
  type HeldComputer,
  type MachineReport,
  type ProvisionedConnector,
  rules,
} from "./connector.ts";
import { type ListedMachine, type Machine, type MachineKind, machines } from "./contract.ts";
import { withCredentials } from "./credentialed.ts";
import { MachineEnv, type MachineTarget } from "./env.ts";
import { readPreparedImage } from "./images.ts";
import { capText, cutFromRead, OUTPUT_CAP_CHARS } from "./output-cap.ts";
import { stopIfAborted, unlessStopped } from "./stopping.ts";
import { implementPanels, NO_PREVIEWS } from "./panels.ts";
import {
  implementPairing,
  isOnline,
  linkReport,
  linkSandbox,
  pairedConnector,
  revokeLink,
  sha256 as sha,
  TOKEN_PREFIX,
} from "./pairing.ts";
import { DIRECT_SANDBOX, NONE } from "./providers.ts";

const context = BACKGROUND_CONTEXT;
/** How long what a thread was told about its machines is taken as still so. */
const USABLE_FOR_MS = 5_000;
/** Finding the machine a call is for is said in the log when it took this long. */
const SLOW_FIND_MS = 150;
const DEFAULT_EXEC_TIMEOUT_MS = 120_000;
const MAX_EXEC_TIMEOUT_MS = 600_000;
/** How long an enrollment token is good for. A daemon that has not dialled in by then never will. */
const ENROLL_TTL_MS = 10 * 60_000;
/** What every enrollment token starts with, so that anything else is refused unread. */
const ENROLL_PREFIX = "docodee_";
/** How many sandboxes of its own a thread may have, unless the deployment says otherwise. */
const DEFAULT_THREAD_MACHINES = 3;
/** How many other threads are asked what they are working on, when a thread looks at machines. */
const MAX_THREADS_ASKED = 20;
/**
 * How the daemon is started on a machine that has only a shell: fetched from the server it is
 * about to dial, and run in the foreground. A connector that has the daemon already runs that.
 */
const BOOT_COMMAND =
  'mkdir -p "$HOME/.do-code/bin" && curl -fsSL "$DOCODE_SERVER/daemon.js" -o "$HOME/.do-code/bin/daemon.cjs" && exec node "$HOME/.do-code/bin/daemon.cjs"';
/** The entries a thread's timeline gets from here. */
const STARTED = "machines.started";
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
type UsableMachine = Machine & { machineKey: string; home: string | null; given?: boolean };
/** A machine as it is put to people: without what only reaching it needs. */
const shown = ({
  machineKey: _key,
  home: _home,
  given: _given,
  ...machine
}: UsableMachine): Machine => machine;
/**
 * The machine a call that names none works on: the one the thread settled on, else the one it
 * was given, else the first that may be picked without being named.
 */
const workingOf = (list: UsableMachine[], settled: string | null): UsableMachine | undefined =>
  list.find((one) => one.id === settled) ??
  list.find((one) => one.given === true) ??
  list.find(rules.pickedUnnamed);
type Target = MachineTarget & { machine: UsableMachine };

/** Where a thread is working: the machine it settled on, and the directory there. */
const CurrentDoc = doc<{ machineId: string | null; cwd: string | null }>(
  "machines.current",
  () => ({
    machineId: null,
    cwd: null,
  }),
);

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
  return safe === "" || safe === "." || safe === ".." ? "file" : safe.slice(0, 200);
}

const said = (text: string): ToolExecutionResult => ({ output: [{ type: "text", text }] });

/** `read` as pi-durable describes it, with what is sent of a long file as it is here. */
const READ_DESCRIPTION = `Read the contents of a file. Supports text files and images (jpg, png, gif, webp). Images are sent as attachments. Text is read up to 2000 lines or 50KB, and of that you are sent at most ${OUTPUT_CAP_CHARS / 1000}k characters: the start and the end, with the lines left out named between them. Use offset/limit to read a part of a large file, and search it (grep) to find the part you need.`;
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Times the steps of one piece of work: `lap` puts the time since the last lap under a name.
 * A sandbox's start is slow in several places that are not ours, and one log line with these
 * says which.
 */
function stopwatch() {
  const began = Date.now();
  let last = began;
  const ms: Record<string, number> = {};
  return {
    ms,
    lap(step: string) {
      const now = Date.now();
      ms[step] = (ms[step] ?? 0) + now - last;
      last = now;
    },
    total: () => Date.now() - began,
  };
}
type Stopwatch = ReturnType<typeof stopwatch>;

function randomToken(): string {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...raw))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

/**
 * What was written to each machine for this thread from the credential store: each file's path
 * and a digest of it, by machine id, so that a file is written once and again when it changes.
 */
const CredentialFilesDoc = doc<{ written: Record<string, Record<string, string>> }>(
  "machines.credential-files",
  () => ({ written: {} }),
);

/** The threads asking to use somebody's machine, until its owner answers. */
const RequestsDoc = doc<{
  requests: Record<string, { id: string; machine: string; reason: string; createdAt: number }>;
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
    description: "The machines threads work on, and the file and shell tools' way onto them.",
    core: true,
  },
  contracts: [machines],
  server(bb: TrustedServerApi) {
    const config = readConfig(bb.env);
    const links = bb.computers;
    if (links !== null) bb.add(machines.connector, pairedConnector);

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
     * What the deployment names in DOCODE_SANDBOX or DOCODE_SANDBOX_KINDS that no connector is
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
        return `DOCODE_SANDBOX is "${sandbox}", which no machine kind on this deployment is called, so threads get no sandbox of their own. ${known}`;
      }
      const kinds = unknown(config.sandboxKinds ?? []);
      if (kinds.length > 0) {
        const quoted = kinds.map((name) => `"${name}"`).join(", ");
        return `DOCODE_SANDBOX_KINDS names ${quoted}, which no machine kind on this deployment is called. ${known}`;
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
              : config.sandboxKinds.includes(connector.id) && connector.lacks?.() === undefined,
        );
    /** The connector a thread with no machine is given a sandbox from, where there is one. */
    const ownSandboxConnector = (kind: string = config.sandbox): MachineConnector | undefined => {
      const connector = kind === NONE ? null : connectorOf(kind);
      return connector !== null &&
        rules.startedForAThread(connector.traits) &&
        connector.lacks?.() === undefined
        ? connector
        : undefined;
    };
    const threadMachines = Math.max(
      0,
      Number(bb.env.DOCODE_THREAD_MACHINES ?? DEFAULT_THREAD_MACHINES) || 0,
    );
    // How long a started machine's daemon is waited for in all: half of it, then the daemon is
    // started once more with a token of its own and waited for as long again.
    const startWaitMs = Number(bb.env.DOCODE_MACHINE_START_MS ?? 30_000);
    const attemptWaitMs = Math.max(1, Math.round(startWaitMs / 2));
    // The most a connector is waited for to make or start a machine, whatever it is: a
    // connector has shorter waits of its own for each thing it asks of its provider.
    const providerWaitMs = Number(bb.env.DOCODE_MACHINE_PROVIDER_MS ?? 120_000);

    const toMachine = (row: MachineRow): UsableMachine => {
      const connector = connectorOf(row.kind);
      // The traits it was made with stand, whatever its connector says now.
      const traits: ConnectorTraits =
        row.traits === null ? (connector?.traits ?? DIRECT_SANDBOX) : JSON.parse(row.traits);
      const owner = (row.owner ??
        (traits.provision === "enrolled" ? `user:${row.owner_id}` : "workspace")) as MachineOwner;
      const report = row.report === null ? undefined : (JSON.parse(row.report) as MachineReport);
      return {
        id: row.id,
        name: row.name,
        connector: row.kind,
        kind: row.kind,
        traits,
        owner,
        ...(row.external_id === null ? {} : { externalId: row.external_id }),
        ownerId: row.owner_id === "" ? null : row.owner_id,
        personal: rules.neverByDefault({ traits, owner }) && owner.startsWith("user:"),
        realPrograms:
          report?.capabilities.realPrograms ??
          (connector !== null && isDirect(connector) ? connector.realPrograms : true),
        readOnly: row.read_only === 1,
        shared: owner === "workspace" ? true : owner.startsWith("user:") && row.shared === 1,
        ...(report === undefined ? {} : { report }),
        createdAt: row.created_at,
        machineKey: row.machine_key ?? row.id,
        home: row.home,
      };
    };
    const select = `SELECT c.id, c.owner_id, c.kind, c.name, c.machine_key, c.home,
        c.read_only, c.shared, c.created_at, f.external_id, f.traits, f.owner, f.report
      FROM docode_computers c LEFT JOIN machines_facts f ON f.id = c.id`;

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
      /** A machine as people see it: with what its daemon says of it now, where it has one. */
      const withOnline = async (machine: UsableMachine): Promise<Machine> => {
        if (machine.traits.transport !== "link") return shown(machine);
        const { online, report, readOnly, daemon } = await linkReport(links, machine.id);
        return {
          ...shown(machine),
          online,
          ...(daemon === undefined ? {} : { daemon }),
          ...(report === undefined ? {} : { report }),
          // What its daemon said when it last connected holds too: one that was paired to be
          // written to and has since been set to refuse writes is read-only.
          readOnly: machine.readOnly || readOnly === true,
        };
      };
      const forget = async (id: string) => {
        await db.batch([
          { sql: "DELETE FROM docode_computers WHERE id = ?", params: [id] },
          { sql: "DELETE FROM machines_facts WHERE id = ?", params: [id] },
          { sql: "DELETE FROM machines_grants WHERE machine_id = ?", params: [id] },
        ]);
      };
      const freeName = async (wanted: string): Promise<string> => {
        const taken = new Set(
          (await db.all<{ name: string }>("SELECT name FROM docode_computers")).map((row) =>
            row.name.toLowerCase(),
          ),
        );
        let name = wanted;
        for (let suffix = 2; taken.has(name.toLowerCase()); suffix++) name = `${wanted}-${suffix}`;
        return name;
      };
      /** A thread, and the threads above it: a sub-thread works where its parent does. */
      const lineageOf = async (threadId: string) => {
        const thread = await db.get<{ created_by: string | null; parent_id: string | null }>(
          "SELECT created_by, parent_id FROM docode_threads WHERE id = ?",
          threadId,
        );
        if (thread === undefined) return undefined;
        const lineage = [threadId];
        for (let parent = thread.parent_id; parent !== null && lineage.length < 10;) {
          lineage.push(parent);
          const above = await db.get<{ parent_id: string | null }>(
            "SELECT parent_id FROM docode_threads WHERE id = ?",
            parent,
          );
          parent = above?.parent_id ?? null;
        }
        return { ...thread, lineage };
      };

      /**
       * A token that enrolls one machine's daemon once, and how to start the daemon with it.
       * Only the token's hash is kept. The token the machine had before stops admitting anyone:
       * a daemon started again is the machine from then on.
       */
      const mintBoot = async (machineId: string): Promise<Boot> => {
        if (config.baseUrl === undefined) {
          fail(
            "unavailable",
            "A sandbox's daemon dials the server, so DOCODE_BASE_URL must be set",
          );
        }
        const token = `${ENROLL_PREFIX}${randomToken()}`;
        await db.batch([
          {
            sql: "UPDATE machines_facts SET enroll_hash = ?, enroll_expires = ? WHERE id = ?",
            params: [await sha(token), bb.now() + ENROLL_TTL_MS, machineId],
          },
          {
            sql: "UPDATE docode_computers SET token_hash = NULL WHERE id = ?",
            params: [machineId],
          },
        ]);
        return {
          command: BOOT_COMMAND,
          env: { DOCODE_SERVER: config.baseUrl!.replace(/\/+$/, ""), DOCODE_ENROLL_TOKEN: token },
        };
      };
      /** One line for each sandbox made or woken: whether it came up, and where the time went. */
      const started = (
        how: "create" | "wake",
        machine: string,
        connector: string,
        externalId: string | undefined,
        ok: boolean,
        watch: Stopwatch,
      ) =>
        bb.log.info("sandbox start", {
          how,
          machine,
          connector,
          externalId,
          ok,
          // Whether the daemon had to be started a second time before it dialled in.
          again: watch.ms.missed !== undefined,
          total: watch.total(),
          ms: watch.ms,
        });
      const dialledIn = async (machineId: string): Promise<boolean> => {
        const until = Date.now() + attemptWaitMs;
        for (;;) {
          // A look that is not answered, or fails, is not waited for past the deadline either.
          const looked = await Promise.race([
            isOnline(links, machineId).catch(() => false),
            sleep(Math.max(0, until - Date.now()) + 250).then(() => false),
          ]);
          if (looked) return true;
          if (Date.now() >= until) return false;
          await sleep(100);
        }
      };
      /**
       * Wait for the daemon of a machine that was just stopped to have hung up. Its link goes
       * when its socket closes, a moment after the machine does, and until then the machine
       * counts as online: a look taken in that moment (`wake: false`, which starts nothing) was
       * sent to a daemon that was gone, and waited for it to come back for as long as a dropped
       * connection is waited for. A few looks, further and further apart, and no longer than a
       * couple of seconds in all: a machine whose daemon lingers is stopped all the same.
       */
      const hungUp = async (machineId: string): Promise<void> => {
        for (let pause = 10; pause <= 640; pause *= 2) {
          if (!(await isOnline(links, machineId))) return;
          await sleep(pause);
        }
      };
      /** The answer, or an error once the connector has been waited for as long as anything is. */
      const bounded = async <T>(work: Promise<T>, what: string): Promise<T> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `${what} did not finish within ${Math.round(providerWaitMs / 1000)} seconds`,
                ),
              ),
            providerWaitMs,
          );
        });
        work.catch(() => {});
        try {
          return await Promise.race([work, late]);
        } finally {
          clearTimeout(timer);
        }
      };
      const seconds = Math.max(1, Math.round(attemptWaitMs / 1000));
      /**
       * Wait for the daemon of a machine that was just started. One that has not dialled in by
       * the deadline is started once more, with a token of its own, and waited for as long
       * again: the first may have been refused, or never have run. After that the start has
       * failed, and says so, so that whoever waits is never left waiting.
       */
      const arrive = async (
        machineId: string,
        connector: ProvisionedConnector,
        externalId: string,
        watch: Stopwatch,
      ): Promise<void> => {
        if (await dialledIn(machineId)) return void watch.lap("dial");
        watch.lap("missed");
        // What the daemon wrote there says where it stopped: kept in the log for whoever looks.
        const wrote = await (connector.daemonLog === undefined
          ? Promise.resolve(undefined)
          : bounded(connector.daemonLog(externalId), "reading the daemon's log").catch(
              (error) => `unread: ${reason(error)}`,
            ));
        bb.log.warn("sandbox daemon did not dial in, starting it again", {
          machine: machineId,
          connector: connector.id,
          externalId,
          waited: attemptWaitMs,
          daemon: wrote?.slice(-1500),
        });
        watch.lap("look");
        const boot = await mintBoot(machineId);
        await bounded(connector.start(externalId, boot, watch.lap), "starting its daemon again");
        if (await dialledIn(machineId)) return void watch.lap("redial");
        throw new Error(
          `its daemon was started twice and did not dial in to ${config.baseUrl} either time, waited for ${seconds} seconds each`,
        );
      };

      bb.implement(machines.enroll, async (input) => {
        const text = (value: unknown, limit: number, otherwise: string) =>
          typeof value === "string" && value !== "" && value.length <= limit ? value : otherwise;
        const token = typeof input.token === "string" ? input.token : "";
        if (!token.startsWith(ENROLL_PREFIX)) throw new OpError("forbidden", "Not a token");
        await ready();
        const hash = await sha(token);
        const found = await db.get<{ id: string }>(
          "SELECT id FROM machines_facts WHERE enroll_hash = ? AND enroll_expires >= ?",
          hash,
          bb.now(),
        );
        if (found === undefined) {
          throw new OpError("forbidden", "That token is not valid, was used, or has expired.");
        }
        const linkToken = `${TOKEN_PREFIX}${randomToken()}`;
        const linkHash = await sha(linkToken);
        const home = text(input.home, 1000, "/");
        const said = (input.capabilities ?? {}) as Record<string, unknown>;
        const report: MachineReport = {
          platform: text(input.platform, 40, "linux"),
          arch: text(input.arch, 40, "unknown"),
          home,
          capabilities: {
            realPrograms: said.realPrograms !== false,
            pty: said.pty === true,
            ports: said.ports === true,
            screen: said.screen === true,
            browser: said.browser === true,
          },
        };
        // The token is spent by being replaced with a mark only this call knows. Whoever reads
        // their own mark back is the one daemon that becomes the machine.
        await db.run(
          "UPDATE machines_facts SET enroll_hash = ?, report = ? WHERE id = ? AND enroll_hash = ?",
          `spent:${linkHash}`,
          JSON.stringify(report),
          found.id,
          hash,
        );
        const spent = await db.get<{ enroll_hash: string | null }>(
          "SELECT enroll_hash FROM machines_facts WHERE id = ?",
          found.id,
        );
        if (spent?.enroll_hash !== `spent:${linkHash}`) {
          throw new OpError("forbidden", "That token is not valid, was used, or has expired.");
        }
        await db.run(
          "UPDATE docode_computers SET token_hash = ?, home = ?, platform = ?, hostname = ? WHERE id = ?",
          linkHash,
          home,
          report.platform,
          text(input.hostname, 200, ""),
          found.id,
        );
        const row = await db.get<{ name: string }>(
          "SELECT name FROM docode_computers WHERE id = ?",
          found.id,
        );
        if (row === undefined) throw new OpError("forbidden", "That machine was removed.");
        bb.changed(machines.list);
        return { computerId: found.id, name: row.name, token: linkToken };
      });

      /** The connector threads get their own sandbox from: the owner's choice, or ours. */
      const defaultOf = async (): Promise<string> => {
        await ready();
        const chosen = await db.get<{ kind: string }>("SELECT kind FROM machines_default");
        // A choice whose connector the deployment no longer offers is no choice.
        return chosen !== undefined && (chosen.kind === NONE || givesAThreadOne(chosen.kind))
          ? chosen.kind
          : config.sandbox;
      };
      /** Whether a kind is one a thread with no machine can be given: built in, or started. */
      const givesAThreadOne = (kind: string): boolean => {
        const connector = connectorOf(kind);
        return (
          connector !== null && (isDirect(connector) || ownSandboxConnector(kind) !== undefined)
        );
      };

      bb.implement(machines.kinds, async () => {
        const kinds: MachineKind[] = offered().map((connector) => ({
          id: connector.id,
          label: connector.label,
          description: connector.description,
          traits: connector.traits,
          // What `create` refuses is said here, so that nobody is offered it.
          addable: !(isDirect(connector) && connector.perThread === true),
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
          throw new OpError("forbidden", "Only a person chooses where threads get a sandbox");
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
       * The connectors whose computers are held by another app, which pairs and looks after
       * them: what a person does with one is done there, for them.
       */
      const holders = () =>
        everyConnector().flatMap((connector) =>
          isDirect(connector) && connector.held !== undefined
            ? [{ id: connector.id, traits: connector.traits, held: connector.held }]
            : [],
        );
      /** The holder of a machine by its id (`<connector>:<key>`), and its key there. */
      const heldOf = (machineId: string) => {
        for (const holder of holders()) {
          if (machineId.startsWith(`${holder.id}:`)) {
            return { ...holder, key: machineId.slice(holder.id.length + 1) };
          }
        }
        return undefined;
      };
      const nameOf = async (member: string) => (await bb.person(member))?.name ?? member;
      /** A held computer as Do Code puts a machine to people. */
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
        personal: rules.neverByDefault({ traits: holder.traits, owner: `user:${one.owner}` }),
        realPrograms: true,
        readOnly: one.readOnly,
        shared: one.shared,
        online: one.online,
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
      /** The member a person's call is for; a call with none is not a person's. */
      const personOf = (caller: { user: string | null }) => {
        if (caller.user === null) throw new OpError("forbidden", "Only a person does this");
        return caller.user;
      };

      bb.implement(machines.list, async (_input, { caller }) => {
        await ready();
        const rows = await db.all<MachineRow>(`${select} ORDER BY c.created_at`);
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
        return { machines: [...(await Promise.all(listed.map(withOnline))), ...held] };
      });

      bb.implement(machines.install, async (_input, { caller }) => {
        const holder = holders()[0];
        if (holder === undefined) {
          const origin = bb.env.DOCODE_BASE_URL;
          if (origin === undefined || origin === "") {
            return fail("unavailable", "This deployment has no address to pair a computer with.");
          }
          return { command: pairedConnector.instructions(origin), server: origin };
        }
        return holder.held.install(personOf(caller));
      });

      bb.implement(machines.share, async ({ machineId, member, shared }, { caller }) => {
        const holder = heldOf(machineId);
        if (holder === undefined) {
          return fail(
            "invalid",
            "Only a computer held in Machines is shared with one member; any other is shared with everyone or no one.",
          );
        }
        const one = await holder.held.share(holder.key, member, shared, personOf(caller));
        bb.changed(machines.list);
        return heldMachine(holder, one);
      });

      implementPairing(
        bb,
        db,
        async (id) => {
          const row = await rowOf(id);
          return row === undefined ? undefined : withOnline(toMachine(row));
        },
        async (id) => {
          const row = await rowOf(id);
          return row === undefined ? undefined : toMachine(row);
        },
        links,
        { first: () => holders()[0], of: heldOf, machine: heldMachine, person: personOf },
      );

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
            sql: `INSERT INTO docode_computers (id, owner_id, kind, name, platform, hostname,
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

      /**
       * Start a sandbox whose daemon dials in. The row comes first, so that the token has a
       * machine to be for; a sandbox that cannot be made, or whose daemon never arrives, is
       * taken down again instead of being left to be paid for.
       */
      const startSandbox = async (
        connector: MachineConnector & { create: unknown },
        about: { ownerId: string; name: string; owner: MachineOwner },
        thread: string | null,
        watch: Stopwatch = stopwatch(),
      ): Promise<Machine> => {
        if (!isProvisioned(connector)) return fail("invalid", "Not a sandbox");
        const id = await record(connector, about, thread);
        watch.lap("record");
        let externalId: string | undefined;
        let ok = false;
        try {
          const boot = await mintBoot(id);
          watch.lap("token");
          const making = connector.create({
            name: `${about.name}-${id.slice(4, 12)}`,
            boot,
            lap: watch.lap,
          });
          // One that is made after it was given up on is nobody's: it is deleted when it comes.
          let waiting = true;
          making.then(
            (late) => (waiting ? undefined : connector.destroy(late.externalId).catch(() => {})),
            () => {},
          );
          try {
            externalId = (await bounded(making, "making the sandbox")).externalId;
          } finally {
            waiting = false;
          }
          await db.run("UPDATE machines_facts SET external_id = ? WHERE id = ?", externalId, id);
          watch.lap("save");
          await arrive(id, connector, externalId, watch);
          ok = true;
        } catch (error) {
          // Deleted at its provider, asked twice. One that cannot be deleted keeps its record,
          // so that it is still somebody's: its thread's, deleted with it, or the server's.
          let gone = externalId === undefined;
          if (externalId !== undefined) {
            const delete_ = () => bounded(connector.destroy(externalId!), "deleting the sandbox");
            gone = await delete_()
              .catch(delete_)
              .then(
                () => true,
                () => false,
              );
          }
          if (gone) await forget(id);
          else {
            bb.log.warn("sandbox could not be deleted after it failed to start", {
              machine: id,
              connector: connector.id,
              externalId,
            });
          }
          if (error instanceof OpError) throw error;
          fail(
            "unavailable",
            `${connector.label} could not start a sandbox: ${reason(error)}. ${gone ? "Nothing was left running" : "It is kept on the list of machines, to be removed there"}; the call can be tried again.`,
          );
        } finally {
          started("create", id, connector.id, externalId, ok, watch);
        }
        bb.changed(machines.list);
        return withOnline(toMachine((await rowOf(id))!));
      };

      bb.implement(machines.create, async (input, { caller }) => {
        if (caller.user === null) {
          throw new OpError("forbidden", "A machine is added by a person");
        }
        const connector = offered().find((one) => one.id === input.kind);
        if (connector === undefined)
          return fail("invalid", `This deployment offers no "${input.kind}"`);
        if (isDirect(connector) && connector.perThread === true) {
          fail(
            "invalid",
            `${connector.label} is one thread's alone: every thread already has its own.`,
          );
        }
        const base = (input.name ?? connector.id).trim().replace(/\s+/g, "-") || connector.id;
        const about = {
          ownerId: caller.user,
          name: await freeName(base),
          owner: "workspace" as const,
        };
        if (isProvisioned(connector)) return startSandbox(connector, about, caller.thread);
        const id = await record(connector, about, caller.thread);
        bb.changed(machines.list);
        return shown(toMachine((await rowOf(id))!));
      });

      bb.implement(machines.provision, async (input) => {
        const watch = stopwatch();
        const thread = await lineageOf(input.threadId);
        if (thread === undefined) return fail("not_found", "There is no such thread");
        const can = offered().filter((one) => rules.agentMayAdd(one.traits));
        // The owner's choice of where threads' own sandboxes come from, or ours.
        const chosenFor = await defaultOf();
        const connector =
          input.connector === undefined
            ? (can.find((one) => one.id === chosenFor) ?? can[0])
            : can.find((one) => one.id === input.connector);
        if (connector === undefined) {
          return fail(
            "invalid",
            can.length === 0
              ? "This deployment has no connector that starts a sandbox on demand. A person can add a machine to the workspace, or pair a computer of their own."
              : `There is no connector "${input.connector}" to start a sandbox with. The ones there are: ${can.map((one) => one.id).join(", ")}.`,
          );
        }
        await ready();
        const owner: MachineOwner =
          input.keep === "workspace" ? "workspace" : `thread:${input.threadId}`;
        if (input.keep === "thread") {
          const own = await db.get<{ n: number }>(
            "SELECT COUNT(*) AS n FROM machines_facts WHERE owner = ?",
            owner,
          );
          if ((own?.n ?? 0) >= threadMachines) {
            fail(
              "conflict",
              `This thread already has ${own!.n} sandbox${own!.n === 1 ? "" : "es"} of its own, and ${threadMachines} is the most a thread may have. Use one it has, or remove one first.`,
            );
          }
        }
        const base = (input.name ?? "sandbox")
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-");
        const name = await freeName(base.replace(/^-+|-+$/g, "") || "sandbox");
        watch.lap("prepare");
        return startSandbox(
          connector as MachineConnector & { create: unknown },
          { ownerId: thread.created_by ?? "", name, owner },
          input.threadId,
          watch,
        );
      });

      /**
       * The starts under way, by machine. Two callers that both find a machine's daemon gone
       * (a call and a panel, say) wait for one start: each start gives the machine a token of
       * its own and ends the one before, so the daemon of the first would be refused, and
       * where the second could not start one either nobody would ever dial in.
       */
      const waking = new Map<string, Promise<{ ok: true }>>();
      bb.implement(machines.power, async (input) => {
        if (input.to !== "running") return power(input);
        const under = waking.get(input.machineId);
        if (under !== undefined) return under;
        const mine = power(input).finally(() => waking.delete(input.machineId));
        waking.set(input.machineId, mine);
        return mine;
      });
      const power = async ({
        machineId,
        to,
      }: {
        machineId: string;
        to: "running" | "stopped";
      }): Promise<{ ok: true }> => {
        const row = await rowOf(machineId);
        const machine = row === undefined ? undefined : toMachine(row);
        const connector = machine === undefined ? null : connectorOf(machine.connector);
        if (
          machine === undefined ||
          connector === null ||
          !isProvisioned(connector) ||
          !rules.switchable(machine.traits) ||
          machine.externalId === undefined
        ) {
          return fail("invalid", "This machine is not one the app starts and stops");
        }
        const watch = stopwatch();
        let waking = false;
        let woken = false;
        try {
          if (to === "stopped") {
            await bounded(connector.stop(machine.externalId), "stopping it");
            await hungUp(machineId);
          } else if (!(await isOnline(links, machineId))) {
            waking = true;
            watch.lap("online");
            if (
              (await bounded(connector.status(machine.externalId), "asking for its state")) ===
              "missing"
            ) {
              throw new Error("it no longer exists at its provider");
            }
            watch.lap("status");
            // Stopped, or running with a daemon that is gone: either way it is started again,
            // with a token of its own to enroll with.
            const boot = await mintBoot(machineId);
            watch.lap("token");
            await bounded(connector.start(machine.externalId, boot, watch.lap), "starting it");
            watch.lap("start");
            await arrive(machineId, connector, machine.externalId, watch);
            woken = true;
          }
        } catch (error) {
          if (waking) started("wake", machineId, connector.id, machine.externalId, false, watch);
          if (error instanceof OpError) throw error;
          fail(
            "unavailable",
            `${machine.name} could not be ${to === "stopped" ? "stopped" : "started"}: ${reason(error)}${to === "stopped" ? "" : ". It is still this thread's or the server's machine, and the call can be tried again"}`,
          );
        }
        if (woken) started("wake", machineId, connector.id, machine.externalId, true, watch);
        bb.changed(machines.list);
        return { ok: true as const };
      };

      bb.implement(machines.run, async (input, { signal }) => {
        const row = await rowOf(input.machineId);
        const machine = row === undefined ? undefined : toMachine(row);
        if (machine === undefined) return fail("not_found", "There is no such machine");
        // A computer of someone who is no longer a member is not run on.
        const member =
          !machine.owner.startsWith("user:") ||
          (machine.ownerId !== null && (await isMember(db as never, machine.ownerId)));
        if (!member) return fail("not_found", "There is no such machine");
        if (machine.readOnly) return fail("conflict", `${machine.name} is read-only`);
        if (!machine.realPrograms)
          return fail("unavailable", `${machine.name} cannot run commands`);
        const connector = connectorOf(machine.connector);
        let sandbox: Sandbox | undefined;
        if (machine.traits.transport === "link") {
          if (links === null || machine.home === null || !(await isOnline(links, machine.id))) {
            return fail("unavailable", `${machine.name} is not connected`);
          }
          sandbox = linkSandbox(links, machine.id, { name: machine.name, home: machine.home });
        } else if (connector !== null && isDirect(connector) && connector.perThread !== true) {
          sandbox = connector.open(machine.machineKey, null, {
            name: machine.name,
            home: machine.home,
          });
        }
        if (sandbox === undefined) return fail("unavailable", `${machine.name} cannot be reached`);
        const outcome = await sandbox.exec(input.command, {
          cwd: input.cwd ?? sandbox.home,
          timeoutMs: Math.min(input.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS, MAX_EXEC_TIMEOUT_MS),
          signal,
        });
        await sandbox.flush();
        return {
          exitCode: outcome.exitCode,
          output: outcome.output,
          timedOut: outcome.timedOut === true,
        };
      });

      bb.implement(machines.inUse, async ({ machineId }) => {
        const row = await rowOf(machineId);
        const machine = row === undefined ? undefined : toMachine(row);
        const connector = machine === undefined ? null : connectorOf(machine.connector);
        if (
          machine?.externalId === undefined ||
          connector === null ||
          !isProvisioned(connector) ||
          connector.used === undefined
        ) {
          return { told: false };
        }
        try {
          await bounded(connector.used(machine.externalId), "telling its provider it is in use");
        } catch (error) {
          // The provider's own stop is then that much nearer: said in the log, and tried again
          // by whoever uses the machine next.
          bb.log.info("a provider was not told its machine is in use", {
            machine: machineId,
            connector: connector.id,
            why: reason(error),
          });
          return fail("unavailable", `${machine.name}'s provider was not told: ${reason(error)}`);
        }
        return { told: true };
      });

      /** Delete a machine at its provider, then everything the app knows of it. */
      const remove = async (machine: UsableMachine) => {
        const connector = connectorOf(machine.connector);
        if (machine.traits.lifecycle === "managed" && connector !== null) {
          // The machine first, while nothing else is lost yet. If its provider cannot be reached
          // the record is left, so that it can be tried again instead of paying for a machine
          // nobody can find.
          try {
            if (isProvisioned(connector)) {
              if (machine.externalId !== undefined) await connector.destroy(machine.externalId);
            } else if (isDirect(connector)) {
              await connector.open(machine.machineKey, null)?.destroy?.();
            }
          } catch (error) {
            fail(
              "unavailable",
              `The machine could not be deleted at its provider, so nothing was: ${reason(error)}`,
            );
          }
        }
        // For a machine reached through its daemon this is where it stops being usable: its
        // token goes with the record. Then the connection it has is closed, and its link
        // refuses it for good.
        await forget(machine.id);
        if (machine.traits.transport === "link") await revokeLink(links, machine.id);
        bb.changed(machines.list);
      };

      bb.implement(machines.delete, async ({ machineId }, { caller }) => {
        const holder = heldOf(machineId);
        if (holder !== undefined) {
          await holder.held.remove(holder.key, personOf(caller));
          bb.changed(machines.list);
          return { ok: true as const };
        }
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
          (!machine.owner.startsWith("user:") || machine.ownerId === caller.user || machine.shared);
        if (machine === undefined || (!known && !ofThread)) {
          return fail("not_found", "There is no such machine");
        }
        // Whoever added a machine may remove it, and so may the owner.
        if (!ofThread && caller.role === "member" && row!.owner_id !== caller.user) {
          throw new OpError(
            "forbidden",
            "Only whoever added a machine, or the owner, can delete it",
          );
        }
        await remove(machine);
        return { ok: true as const };
      });

      // The previews that are open are the app's to keep: the gateway answers their addresses.
      const previews = previewStore(db, previewAddress(bb.env));
      bb.implement(machines.previewBook, async ({ threadId, open, close }, { caller }) => {
        if (open !== undefined) {
          if (previewAddress(bb.env) === null) return fail("unavailable", NO_PREVIEWS);
          const {
            threadId: _thread,
            machineId: _machine,
            ...made
          } = await previews.open({ threadId, ...open }, caller.user, bb.now());
          return { previews: [made] };
        }
        if (close !== undefined) await previews.close(threadId, close);
        return {
          previews: (await previews.list(threadId, bb.now())).map(
            ({ threadId: _thread, machineId: _machine, ...one }) => one,
          ),
        };
      });

      // A thread that is settled, or put away, has its own sandboxes stopped now, and the days
      // they are kept start counting. Using the thread again starts them and stops the count.
      const letGo = ({ threadId }: { threadId: string }) =>
        bb.call(machines.settleThread, { threadId }).then(
          () => {},
          (error) =>
            bb.log.warn(`machines: a thread's sandboxes were not stopped: ${reason(error)}`),
        );
      bb.on(threads.settled, letGo);
      bb.on(threads.archived, letGo);
      // A thread that is deleted takes its own sandboxes with it: nothing else could find them.
      bb.on(threads.deleted, async ({ threadId }) => {
        await previews.close(threadId);
        await ready();
        const rows = await db.all<MachineRow>(`${select} WHERE f.owner = ?`, `thread:${threadId}`);
        for (const row of rows) {
          const machine = toMachine(row);
          if (!rules.endsWithThread(machine, threadId)) continue;
          await remove(machine).catch((error) =>
            bb.log.warn(
              `machines: ${machine.name} was not deleted with its thread: ${reason(error)}`,
            ),
          );
        }
      });

      /** Every machine a thread could name, and for each whether it may use it now. */
      const reach = async (threadId: string) => {
        const thread = await lineageOf(threadId);
        if (thread === undefined) return undefined;
        await ready();
        const rows = await db.all<MachineRow>(`${select} ORDER BY c.created_at`);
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
        if (fallback !== null && isDirect(fallback) && fallback.startersMachines !== undefined) {
          // The computers its starter may use, held elsewhere, before what the app keeps.
          const theirs =
            thread.created_by === null
              ? []
              : await fallback.startersMachines(thread.created_by).catch(() => []);
          return {
            machines: [
              ...theirs.map((one, at): UsableMachine => ({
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
                createdAt: 0,
                machineKey: one.key,
                home: one.home,
                // The first is where its starter works by default, and so this thread.
                ...(at === 0 ? { given: true } : {}),
              })),
              ...found.usable,
            ],
          };
        }
        const own: UsableMachine[] = [];
        const has = found.usable.some((one) => !one.owner.startsWith("user:"));
        if (!has && fallback !== null && isDirect(fallback)) {
          if (fallback.perThread !== true) {
            // A server with no machine its threads could use is given one, which they share. It
            // has one id, so that two threads asking at once get the same one.
            const id = SHARED_MACHINE;
            await db.batch([
              {
                sql: `INSERT OR IGNORE INTO docode_computers (id, owner_id, kind, name, platform,
                        hostname, machine_key, read_only, shared, created_at)
                      VALUES (?, ?, ?, 'machine', 'linux', '', ?, 0, 1, ?)`,
                params: [id, thread.created_by ?? "", fallback.id, id, bb.now()],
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
        const { machines: usable } = await bb.call(machines.usable, { threadId });
        // Who is working where: what the other live threads have on their lists.
        const others = await db.all<{ id: string; title: string }>(
          `SELECT id, title FROM docode_threads WHERE archived_at IS NULL
              AND id != ? ORDER BY updated_at DESC LIMIT ${MAX_THREADS_ASKED}`,
          threadId,
        );
        // A thread is named here, with where it works, only if everyone who reads the thread
        // that asks may read it: a private thread's title and folders stay out of the others.
        const named: typeof others = [];
        for (const other of others) {
          if (await readableFrom(db as never, other.id, threadId)) named.push(other);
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
              const data = resource.data as { machine?: unknown; path?: unknown } | null;
              if (!["folder", "worktree", "repository"].includes(resource.kind)) continue;
              if (typeof data?.machine !== "string") continue;
              const path = typeof data.path === "string" ? data.path : resource.title;
              where.set(data.machine, [...(where.get(data.machine) ?? []), path]);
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
        const listed = async (machine: UsableMachine, may: boolean): Promise<ListedMachine> => ({
          name: machine.name,
          connector: connectorOf(machine.connector)?.label ?? machine.connector,
          traits: rules.inWords(machine.traits),
          up: machine.traits.transport === "link" ? await isOnline(links, machine.id) : null,
          own: machine.owner === `thread:${threadId}`,
          usable: may,
          working: working.get(machine.name.toLowerCase()) ?? [],
        });
        return {
          machines: [
            ...(await Promise.all(usable.map((machine) => listed(machine, true)))),
            ...(await Promise.all(found.askable.map((machine) => listed(machine, false)))),
          ],
        };
      });

      bb.implement(machines.grant, async ({ threadId, machine: name, by, allow }) => {
        const found = await reach(threadId);
        const machine = [...(found?.askable ?? []), ...(found?.usable ?? [])].find(
          (one) => one.name.toLowerCase() === name.toLowerCase(),
        );
        // Only the person a machine belongs to says who else works on it.
        if (machine === undefined || !rules.hasAPersonToAsk(machine) || machine.ownerId !== by) {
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
      });
    }

    bb.add(approvals.ability, {
      id: "tool:machines-keep",
      label: "Keep a new machine for the workspace",
      description:
        "A machine added to the workspace stays, and is paid for, until someone removes it.",
      tools: ["machines"],
      actions: ["add"],
      when: (args) => args.keep === "workspace",
      // It costs money to keep.
      default: "ask",
    });
    bb.add(timeline.row, {
      kind: STARTED,
      render: (data) => {
        const started = data as { machine: string; connector: string };
        // Clients show a row's title and detail together, the web app on one line. The
        // name a sandbox gets when nobody chose one ("sandbox", "sandbox-2") says nothing
        // there, and read as "Working in a new sandbox sandbox": only a chosen name is said.
        const chosen = !/^sandbox(-\d+)?$/.test(started.machine);
        return {
          title: "Working in a new sandbox",
          detail: chosen ? `${started.machine}, ${started.connector}` : started.connector,
          status: "done",
        };
      },
    });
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
    // A machine on a thread's list. One the thread started is deleted when the thread is
    // archived and a person says to clean up; one it only uses is left alone.
    bb.add(resources.kind, {
      kind: "machine",
      label: "Machine",
      cleanup: async (resource) => {
        const data = resource.data as { machineId?: unknown } | null;
        if (typeof data?.machineId !== "string") return;
        await bb.call(machines.delete, { machineId: data.machineId }).catch((error) => {
          // Already gone is what was wanted.
          if (!(error instanceof OpError) || error.code !== "not_found") throw error;
        });
      },
    });

    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const threadId = thread.id;
    /**
     * The connector threads get their own sandboxes from, asked for
     * again after a moment. Until it has been asked, and where it cannot be, the deployment's.
     */
    let ownKind: { at: number; kind: string } | undefined;
    const ownSandbox = async (): Promise<MachineConnector | undefined> => {
      if (ownKind === undefined || bb.now() - ownKind.at > 15_000) {
        const kind = await bb
          .call(machines.kinds, {})
          .then((result) => result.default)
          .catch(() => ownKind?.kind ?? config.sandbox);
        ownKind = { at: bb.now(), kind };
      }
      return ownSandboxConnector(ownKind.kind);
    };

    /** The machines built so far, by machine id. Cheap to build; nothing starts until used. */
    const sandboxes = new Map<string, Sandbox>();
    let known: { at: number; machines: UsableMachine[] } | undefined;
    const usable = async (fresh = false): Promise<UsableMachine[]> => {
      if (!fresh && known !== undefined && bb.now() - known.at < USABLE_FOR_MS) {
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
      // Reached through its daemon, a laptop and a sandbox are the same thing to work on.
      const sandbox =
        machine.traits.transport === "link"
          ? links === null || machine.home === null
            ? undefined
            : linkSandbox(links, machine.id, about)
          : connector !== null && isDirect(connector)
            ? connector.open(machine.machineKey, bb.actor, about)
            : undefined;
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
      if (bare === undefined || bb.pick(credentials.forThread) === null) return bare;
      const made = dressed.get(machine.id);
      if (made !== undefined && made.bare === bare) return made.sandbox;
      const { id, name, traits, owner } = machine;
      const sandbox = withCredentials(bare, {
        give: async () =>
          (await bb.pick(credentials.forThread)?.({ id, name, traits, owner })) ?? {
            env: {},
            files: [],
          },
        mask: async () => bb.pick(credentials.mask)?.(threadId),
        written: {
          get: async () => ({ ...((await credentialFiles.get()).written[id] ?? {}) }),
          set: (next) =>
            credentialFiles.update((state) => {
              state.written[id] = next;
            }),
        },
        chmod: machine.realPrograms,
        warn: (message, error) => bb.log.warn(message, { machine: name, reason: reason(error) }),
      });
      dressed.set(machine.id, { bare, sandbox });
      return sandbox;
    };
    const current = thread.doc(CurrentDoc);
    const requests = thread.doc(RequestsDoc);

    const settle = async (machineId: string, cwd: string | null) => {
      await current.update((settled) => {
        settled.machineId = machineId;
        settled.cwd = cwd;
      });
      // The file tools resolve relative paths against the conversation's directory.
      const harness = await bb.harness();
      if (harness !== null) await (await harness.root(context)).configure({ cwd }, context);
    };

    /**
     * Start a sandbox for this thread, which is then the thread's own: on its list as a thing
     * it made, so that archiving the thread offers to delete it, and where it works from now on.
     */
    const startOwn = async (
      input: { connector?: string; name?: string },
      keep: "thread" | "workspace" = "thread",
    ): Promise<UsableMachine | string> => {
      let made: Machine;
      const watch = stopwatch();
      try {
        made = await bb.call(machines.provision, { threadId, keep, ...input });
      } catch (error) {
        return reason(error);
      }
      watch.lap("provision");
      const label = connectorOf(made.connector)?.label ?? made.connector;
      if (keep === "thread") {
        await bb.call(resources.track, {
          threadId,
          kind: "machine",
          title: made.name,
          detail: `${label}, this thread's own`,
          ownership: "owned",
          key: made.id,
          data: { machineId: made.id, machine: made.name },
        });
      }
      watch.lap("track");
      const machine = (await usable(true)).find((one) => one.id === made.id);
      if (machine === undefined) return `${made.name} was started but could not be found again.`;
      watch.lap("list");
      up.set(machine.id, bb.now());
      await settle(machine.id, null);
      watch.lap("settle");
      await thread.report({
        kind: STARTED,
        data: { machine: machine.name, connector: label },
        key: `machines:started:${machine.id}`,
      });
      watch.lap("report");
      // The thread's side of the same start: what it did around the sandbox coming up.
      bb.log.info("sandbox for a thread", {
        thread: threadId,
        machine: machine.id,
        total: watch.total(),
        ms: watch.ms,
      });
      return machine;
    };
    /** One at a time: two calls that both find no machine get the same sandbox. */
    let starting: Promise<UsableMachine | string> | undefined;
    const startFirst = () =>
      (starting ??= startOwn({}).finally(() => {
        starting = undefined;
      }));
    /** When each machine the app switches on and off was last seen with its daemon connected. */
    const up = new Map<string, number>();
    /** Have a machine the app manages running, with its daemon dialled in, or say why not. */
    const wake = async (machine: UsableMachine): Promise<string | undefined> => {
      if (!rules.switchable(machine.traits)) return undefined;
      if (bb.now() - (up.get(machine.id) ?? 0) < USABLE_FOR_MS) return undefined;
      if (!(await isOnline(links, machine.id))) {
        try {
          await bb.call(machines.power, { machineId: machine.id, to: "running" });
        } catch (error) {
          return reason(error);
        }
      }
      up.set(machine.id, bb.now());
      return undefined;
    };

    /**
     * The machine a call is for, ready to be worked on, or why there is none. Named, it is that
     * one. Otherwise it is the one the thread settled on, else the first that may be picked
     * without being named: a machine with someone's things on it is never meant by default.
     * `start` is for a call that is about to do something: where nothing was settled on and the
     * deployment starts sandboxes, the thread is given one of its own.
     */
    const resolve = async (
      name: string | undefined,
      start = false,
      took?: (step: "list" | "own" | "wake") => void,
    ): Promise<Target | string> => {
      const wanted = name?.trim().toLowerCase() ?? "";
      const told = known;
      let list = await usable();
      // A machine named that was not there a moment ago may have been paired or shared since:
      // look again before saying there is none.
      if (wanted !== "" && !list.some((one) => one.name.toLowerCase() === wanted)) {
        list = await usable(true);
      }
      took?.("list");
      /** Whether the list was asked for just now, and not what was said a moment ago. */
      let fresh = known !== told;
      const settled = await current.get();
      let machine: UsableMachine | undefined;
      const named = name !== undefined && name.trim() !== "";
      if (
        !named &&
        start &&
        (await ownSandbox()) !== undefined &&
        workingOf(list, settled.machineId) === undefined
      ) {
        const made = await startFirst();
        if (typeof made === "string") return made;
        list = await usable();
        fresh = true;
      }
      took?.("own");
      if (list.length === 0 && !named) {
        return "This thread has no machine to work on. A person can add one to the workspace, or pair a computer of their own.";
      }
      const settledNow = named ? settled : await current.get();
      if (name !== undefined && name.trim() !== "") {
        machine = list.find((one) => one.name.toLowerCase() === name.trim().toLowerCase());
        if (machine === undefined) {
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
        if (start && settledNow.machineId === null) {
          const first = machine.id;
          await current.update((settled) => {
            settled.machineId ??= first;
          });
        }
      }
      if (rules.checkedEveryUse(machine) && !fresh) {
        // A machine with someone's things on it is asked about every time it is used, not
        // every few seconds: when its owner stops sharing it, that holds from the next call.
        const id = machine.id;
        machine = (await usable(true)).find((one) => one.id === id);
        if (machine === undefined) {
          return `This thread can no longer use "${name ?? "that computer"}": it was removed, or is no longer shared.`;
        }
      }
      if (start) {
        const asleep = await wake(machine);
        took?.("wake");
        if (asleep !== undefined) return asleep;
        // Being used is what keeps a sandbox of the thread's own from being stopped as idle.
        void panels?.touch(machine.id);
      }
      const sandbox = reached(machine);
      if (sandbox === undefined) {
        return machine.traits.transport === "link"
          ? `The machine "${machine.name}" has not connected yet.`
          : `The machine "${machine.name}" cannot be reached: this deployment no longer offers its kind.`;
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
    /**
     * Work on a machine, from its first moment to its last: the machine counts as used for as
     * long as it goes on, so a command that runs longer than the idle time is not stopped
     * under itself, by the app or by its provider. What its use set going (the use written
     * down, the provider told) is waited for before the call answers.
     */
    const whileUsed = async <T>(machineId: string, work: () => Promise<T>): Promise<T> => {
      const release = panels?.hold(machineId);
      try {
        return await work();
      } finally {
        release?.();
        await panels?.written();
      }
    };
    // For work that outlasts a call, such as a look at a command left running: each such look
    // is a use of the machine, which is what keeps one with a command running from being idle.
    bb.add(machines.target, async (name, signal) => {
      const target = await unlessStopped(resolve(name, true), signal);
      await panels?.written();
      return target;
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
      if (output === undefined || !output.some((item) => item.type === "text")) return result;
      const path = typeof args.path === "string" ? args.path : "the file";
      const first =
        typeof args.offset === "number" && args.offset > 1 ? Math.trunc(args.offset) : 1;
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
            ...(inner.parameters as { properties?: Record<string, unknown> }).properties,
            machine: MACHINE_PARAMETER,
          },
        } as typeof inner.parameters,
        // The inner tool checks the shape of its own arguments; ours is taken off before it sees them.
        prepareArguments: undefined,
        execute: async (args, api, c) => {
          const { machine, ...rest } = args as Record<string, unknown> & { machine?: string };
          // Making a machine ready can take a while: a sandbox is started or woken, and its
          // daemon dials in. A run that is stopped meanwhile does not wait for that, and its
          // call does nothing on the machine once it is there. The sandbox goes on starting and
          // is the thread's own: the next call finds it, or waits for the same one.
          const signal = c.abortSignal;
          const asked = bb.now();
          const target = await unlessStopped(resolve(machine, true), signal);
          const found = bb.now();
          stopIfAborted(signal);
          if (typeof target === "string") return failed(target) as never;
          if (target.machine.readOnly && inner.name !== "read") {
            return failed(
              `${target.machine.name} is read-only: nothing can be changed there.`,
            ) as never;
          }
          const named = typeof machine === "string" && machine.trim() !== "";
          try {
            return await whileUsed(target.machine.id, async () => {
              // A call for the machine the thread is working on keeps the directory it works in.
              const env = named || api.env === undefined ? new MachineEnv(target) : api.env;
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
            });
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
     * What a message finds: the machine the thread works on, and whether the person it is from
     * may use it. Where there is none they may use, and none would be started at the first
     * call, the tools that need one are not offered to the model, and the section says why.
     */
    let finds: { machine: UsableMachine | undefined; may: boolean } | undefined;
    bb.add(threadHost.withheld, {
      list: async (answering) => {
        // Asked afresh, and not kept: what a call finds is looked up on its own.
        const { machines: list } = await bb.call(machines.usable, { threadId });
        const settled = await current.get();
        const machine = workingOf(list, settled.machineId);
        const connector = machine === undefined ? null : connectorOf(machine.connector);
        const may =
          machine === undefined
            ? (await ownSandbox()) !== undefined
            : answering === null ||
              connector === null ||
              !isDirect(connector) ||
              connector.mayUse === undefined ||
              (await connector.mayUse(machine.machineKey, answering).catch(() => true));
        finds = { machine, may };
        if (may) return [];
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
            const TOOL =
              "The `machines` tool lists machines and who is working where on them, starts a sandbox of your own (`add`), settles on one (`use`), and asks a person for a computer of theirs (`request`).";
            // What the web app does with `![](path)` (`@do-code/client/pages`' `pages.link`, `readMedia`).
            const PICTURES =
              "To show people a picture that is a file on the machine you are working on (a screenshot, a chart you saved), write it in your reply as a Markdown image with its absolute path, on a line of its own: `![what it shows](/path/to/shot.png)`. PNG, JPEG, GIF and WebP files up to 10 MB are drawn in the conversation. The picture is kept with the thread as it is when you reply, so make it before you name it, and give a later version a new file name.";
            if (finds?.may === false && finds.machine !== undefined) {
              return `This thread works on ${finds.machine.name}, which the person you are answering now may not use, so the file and shell tools are not offered while you answer them. Answer in words, and if what they ask needs the machine, say so: its owner can share it with them, or they can start a thread of their own on a computer of theirs.`;
            }
            if (list.length === 0) {
              return ownSandboxConnector(ownKind?.kind) !== undefined
                ? `The file and shell tools (read, write, edit, bash) run on a machine. You have none yet: the first call starts a sandbox of this thread's own. ${rules.advice(ownSandboxConnector()!.traits).replace(/^it/, "It")}. ${TOOL}\n${PICTURES}`
                : `You have no machine to work on, so the file and shell tools are not offered. Answer in words, and say so if a task needs one: the person who started this thread can pair a computer of their own, or have one shared with them, and start a thread there. ${TOOL}`;
            }
            const settled = await current.get();
            const working = workingOf(list, settled.machineId);
            const lines = list.map((machine) => {
              const sandbox = sandboxOf(machine);
              const notes = [
                rules.endsWithThread(machine, threadId)
                  ? "this thread's own sandbox, stopped and deleted with the thread"
                  : rules.neverByDefault(machine) && machine.id === working?.id
                    ? "a person's own computer, the one this thread works on"
                    : rules.neverByDefault(machine)
                      ? "a person's own computer: use it only when it is named, by a person or by what you remember about where their work lives"
                      : machine.owner === "workspace"
                        ? "a machine of this workspace, which other threads may be using too"
                        : "a sandbox of the thread that started this one",
                rules.advice(machine.traits),
                machine.realPrograms
                  ? "has real programs"
                  : "a lightweight shell: the usual text tools work (ls, cat, grep, sed, awk, jq, find, curl), but there are no real programs such as git, package managers or compilers. If a task needs one of those, say so instead of working around it",
                ...(machine.readOnly ? ["read-only"] : []),
                ...(sandbox === undefined ? [] : [`home ${sandbox.home}`]),
              ];
              return `- ${machine.name}: ${notes.join("; ")}.`;
            });
            return [
              "The file and shell tools (read, write, edit, bash) run on a machine. The machines you can use:",
              ...lines,
              working === undefined
                ? "None of them is used unless you name it: pass `machine` on each call."
                : list.length === 1
                  ? `Calls run on ${working.name}.`
                  : `Calls run on ${working.name} unless you pass \`machine\` to name another.`,
              ...(settled.cwd === null ? [] : [`You are working in ${settled.cwd}.`]),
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
              'Look at and manage the machines you work on. `list`: every machine you may use or ask for, its traits, whether it is up, and who else is working where on it. `use`: settle on one, by name. `add`: start a sandbox (keep "thread", the default, makes it this thread\'s own, deleted with it; keep "workspace" adds it to the workspace for good, which asks a person first). `release`: stop using one; your own sandbox is stopped and its files kept. `remove`: delete a sandbox of your own. `request`: ask the owner of a computer you may not use, with a reason. `preview`: put a port a server of yours listens on onto the thread\'s list, so a person can open it.',
            parameters: Type.Object({
              action: Type.Union(
                ["list", "use", "add", "release", "remove", "request", "preview"].map((id) =>
                  Type.Literal(id),
                ),
              ),
              name: Type.Optional(
                Type.String({ description: "The machine, or what to call a new one" }),
              ),
              connector: Type.Optional(
                Type.String({
                  description: "For add: which connector. Leave out for the default.",
                }),
              ),
              keep: Type.Optional(Type.Union([Type.Literal("thread"), Type.Literal("workspace")])),
              reason: Type.Optional(Type.String({ description: "For request: why you need it" })),
              port: Type.Optional(
                Type.Number({ description: "For preview: the port your server listens on" }),
              ),
              title: Type.Optional(Type.String({ description: "For preview: what to call it" })),
            }),
            execute: async (args) => {
              const input = args as Record<string, unknown>;
              const action = actions[String(input.action)];
              if (action === undefined)
                return failed(`There is no action "${String(input.action)}".`);
              return said(await action(input));
            },
          }),
          defineTool({
            name: SAVE_ATTACHMENT_TOOL,
            // Described to the model only once it loads it (`load_tools`).
            deferred: true,
            description:
              "Put a file a person attached to a message onto a machine, so that you can open it there. `id` is the file's id, as the note with the message gives it. It is written to the machine you are working on, under the machine's home in `.do-code/attachments/<id>/` with its own name, unless `path` says where; the answer is the path it was written to. " +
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
              const input = args as { id?: unknown; path?: unknown; machine?: unknown };
              const id = typeof input.id === "string" ? input.id.trim() : "";
              const blobs = bb.actor?.blobs;
              const listed =
                blobs === undefined || !MESSAGE_FILE_ID.test(id)
                  ? undefined
                  : (await blobs.list(messageFilePrefix(id)))[0];
              const name = listed === undefined ? undefined : messageFileNameOf(id, listed.key);
              if (blobs === undefined || listed === undefined || name === undefined) {
                return failed(
                  `There is no attached file with the id "${id.slice(0, 80)}" in this thread. The ids are in the note that came with the message it was attached to.`,
                );
              }
              const signal = c.abortSignal;
              const target = await unlessStopped(
                resolve(typeof input.machine === "string" ? input.machine : undefined, true),
                signal,
              );
              stopIfAborted(signal);
              if (typeof target === "string") return failed(target);
              if (target.machine.readOnly) {
                return failed(`${target.machine.name} is read-only: nothing can be written there.`);
              }
              const asked = typeof input.path === "string" ? input.path.trim() : "";
              const path =
                asked === ""
                  ? `${target.sandbox.home.replace(/\/$/, "")}/.do-code/attachments/${id}/${attachmentFileName(name)}`
                  : within(target, asked);
              const directory = path.slice(0, path.lastIndexOf("/"));
              try {
                const stored = await blobs.get(listed.key);
                if (stored === undefined)
                  return failed("That file is no longer kept by the server.");
                const bytes = await stored.bytes();
                await whileUsed(target.machine.id, async () => {
                  if (directory !== "") {
                    await target.sandbox.fs.mkdir(directory, { recursive: true });
                  }
                  await target.sandbox.fs.writeFile(path, bytes);
                  await target.sandbox.flush();
                });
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
      if (typeof name !== "string" || name.trim() === "") return "Say which machine: pass `name`.";
      const list = await usable(true);
      return (
        list.find((one) => one.name.toLowerCase() === name.trim().toLowerCase()) ??
        `There is no machine called "${name}" that this thread may use. The ones it may: ${list.map((one) => one.name).join(", ") || "none"}.`
      );
    };
    const untrack = async (machineId: string) => {
      const { resources: list } = await bb.call(resources.list, { threadId });
      for (const resource of list) {
        const data = resource.data as { machineId?: unknown } | null;
        if (resource.kind === "machine" && data?.machineId === machineId) {
          await bb.call(resources.untrack, { threadId, resourceId: resource.id });
        }
      }
    };

    const actions: Record<string, (args: Record<string, unknown>) => Promise<string>> = {
      list: async () => {
        const { machines: list } = await bb.call(machines.overview, { threadId });
        if (list.length === 0) {
          return "There are no machines this thread may use or ask for. `add` starts a sandbox, where the deployment has a connector for one.";
        }
        return list
          .map((machine) =>
            [
              `- ${machine.name} (${machine.connector}): ${machine.traits}.`,
              machine.up === null ? "" : machine.up ? " Up." : " Not connected.",
              machine.own ? " This thread's own." : "",
              machine.usable ? "" : " Somebody's own, not shared with this thread: `request` it.",
              ...machine.working.map(
                (other) => `\n  - "${other.title}" is working in ${other.where.join(", ")}`,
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
        await settle(machine.id, null);
        return `Calls now run on ${machine.name}, starting in ${target.sandbox.home}. ${rules.advice(machine.traits).replace(/^it/, "It")}.`;
      },
      add: async ({ connector, name, keep }) => {
        const made = await startOwn(
          {
            ...(typeof connector === "string" ? { connector } : {}),
            ...(typeof name === "string" ? { name } : {}),
          },
          keep === "workspace" ? "workspace" : "thread",
        );
        if (typeof made === "string") return made;
        return keep === "workspace"
          ? `Started ${made.name} and added it to the workspace: its threads may all use it, and it stays until someone removes it. Calls now run on it.`
          : `Started ${made.name}, a sandbox of this thread's own. Calls now run on it. It is deleted when the thread is archived and cleaned up.`;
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
        if (!rules.endsWithThread(machine, threadId))
          return `No longer working on ${machine.name}.`;
        up.delete(machine.id);
        try {
          await bb.call(machines.power, { machineId: machine.id, to: "stopped" });
        } catch (error) {
          return `No longer working on ${machine.name}, but it could not be stopped: ${reason(error)}`;
        }
        return `Stopped ${machine.name}. Its files are kept: using it again starts it.`;
      },
      remove: async ({ name }) => {
        const machine = await byName(name);
        if (typeof machine === "string") return machine;
        if (!rules.endsWithThread(machine, threadId)) {
          return `${machine.name} is not this thread's own, so it is not this thread's to delete. \`release\` stops using it.`;
        }
        try {
          await bb.call(machines.delete, { machineId: machine.id });
        } catch (error) {
          return reason(error);
        }
        await untrack(machine.id);
        sandboxes.delete(machine.id);
        up.delete(machine.id);
        known = undefined;
        return `Deleted ${machine.name}, with everything on it.`;
      },
      preview: async ({ name, port, title }) => {
        if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
          return "Say which port: pass `port`, a number.";
        }
        // Where the deployment has no host for previews nothing is put on the list: a preview
        // there could never be opened, and the agent would have told its person that it can.
        if (previewAddress(bb.env) === null) {
          return `${NO_PREVIEWS} Nothing was put on this thread's list. What is served on port ${port} can still be reached from the machine itself (with curl, say); tell the person that they cannot open it from here.`;
        }
        const target = await resolve(typeof name === "string" ? name : undefined, true);
        if (typeof target === "string") return target;
        const label =
          typeof title === "string" && title.trim() !== "" ? title.trim() : `Port ${port}`;
        await bb.call(resources.track, {
          threadId,
          kind: "preview",
          title: label,
          detail: `Port ${port} on ${target.machine.name}`,
          ownership: "owned",
          key: `${target.machine.name}:${port}`,
          data: { machine: target.machine.name, port, title: label },
        });
        return `Put port ${port} of ${target.machine.name} on this thread's list as a preview. People open it from there, at an address of its own.`;
      },
      request: async ({ name, reason: why }) => {
        if (typeof name !== "string" || name.trim() === "")
          return "Say which machine: pass `name`.";
        const { machines: list } = await bb.call(machines.overview, { threadId });
        const machine = list.find((one) => one.name.toLowerCase() === name.trim().toLowerCase());
        if (machine === undefined) return `There is no machine called "${name}" to ask for.`;
        if (machine.usable)
          return `This thread may already use ${machine.name}: name it on a call.`;
        const id = randomId("mrq");
        await requests.update((state) => {
          for (const [key, asked] of Object.entries(state.requests)) {
            if (asked.machine === machine.name) delete state.requests[key];
          }
          state.requests[id] = {
            id,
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
      watch: async (listener) => (await requests.watch?.(listener)) ?? (() => {}),
    });

    bb.implement(machines.answerRequest, async ({ requestId, action }, { caller }) => {
      const asked = (await requests.get()).requests[requestId];
      if (asked === undefined) return fail("not_found", "That request was already answered");
      const allowed = action === "allow";
      const { ok } =
        caller.user === null
          ? { ok: false }
          : await bb.call(machines.grant, {
              threadId,
              machine: asked.machine,
              by: caller.user,
              allow: allowed,
            });
      if (!ok) throw new OpError("forbidden", `Only the owner of ${asked.machine} can answer this`);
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
    });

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
        bb.log.info("a machine found slowly", { thread: threadId, ms: bb.now() - began, ...steps });
      }
      if (typeof target === "string") fail("unavailable", target);
      // What this use set going (the use written down, the provider told every few minutes)
      // is done before the operation goes on: nothing of it is left to outlive the answer.
      await panels?.written();
      return target as Target;
    };

    /** A machine as it stands: one that was stopped is left stopped, and is not a use of it. */
    const asItIs = async (name: string | undefined): Promise<Target> => {
      const target = await resolve(name, false);
      if (typeof target === "string") return fail("unavailable", target);
      if (rules.switchable(target.machine.traits) && !(await isOnline(links, target.machine.id))) {
        return fail("unavailable", `${target.machine.name} is stopped`);
      }
      return target as Target;
    };

    bb.implement(machines.exec, async (input, { signal }) => {
      const target = input.wake === false ? await asItIs(input.machine) : await need(input.machine);
      if (target.machine.readOnly) fail("conflict", `${target.machine.name} is read-only`);
      const run = () =>
        target.sandbox.exec(input.command, {
          cwd: input.cwd ?? target.cwd,
          timeoutMs: Math.min(input.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS, MAX_EXEC_TIMEOUT_MS),
          signal,
          ...(input.env === undefined ? {} : { env: input.env }),
        });
      // A look (`wake: false`) is no use of the machine, however long it takes.
      const outcome = await (input.wake === false ? run() : whileUsed(target.machine.id, run));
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
        up.delete(machineId);
        if (!deleted) return;
        sandboxes.delete(machineId);
        known = undefined;
      },
    });
    bb.implement(machines.writeFile, async (input) => {
      const target = await need(input.machine);
      if (target.machine.readOnly) fail("conflict", `${target.machine.name} is read-only`);
      await target.sandbox.fs.writeFile(
        within(target, input.path),
        new TextEncoder().encode(input.text),
      );
      await target.sandbox.flush();
      return { ok: true as const };
    });
    bb.implement(machines.current, async () => {
      const target = await resolve(undefined);
      if (typeof target === "string") return { machine: null, cwd: null, home: null };
      return { machine: shown(target.machine), cwd: target.cwd, home: target.sandbox.home };
    });
    bb.implement(machines.setCurrent, async (input) => {
      const target = await need(input.machine);
      await settle(target.machine.id, input.cwd ?? null);
      return { ok: true as const };
    });
  },
});
