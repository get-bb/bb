import { computerSandbox, linkStatus } from "@do-code/computers";
import { fail, OpError } from "@do-code/plugin";
import type { TrustedServerApi } from "@do-code/plugin/trusted";
import { roleIn } from "@do-code/server";
import type { Sandbox } from "@do-code/sandbox";
import type { EnrolledConnector, MachineReport, Ruled } from "./connector.ts";
import { rules } from "./connector.ts";
import { type Machine, machines } from "./contract.ts";
import { OWN_COMPUTER, PAIRED } from "./providers.ts";

const PAIRING_TTL_MS = 10 * 60_000;
const MAX_PENDING_PAIRINGS = 200;
const MAX_COMPUTERS_PER_USER = 20;
/** Letters and digits that are not mistaken for one another when read off a terminal. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** What every token of a paired computer starts with, so that anything else is refused unread. */
export const TOKEN_PREFIX = "docodec_";

type Database = NonNullable<TrustedServerApi["db"]>;
type Links = NonNullable<TrustedServerApi["computers"]>;

type PairRow = {
  code: string;
  name: string;
  platform: string;
  hostname: string;
  home: string;
  read_only: number;
  expires_at: number;
  computer_id: string | null;
};

type OwnedRow = {
  id: string;
  owner_id: string;
  workspace_id: string;
  kind: string;
  name: string;
};

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomToken(bytes = 32): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...raw))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function randomCode(): string {
  const raw = crypto.getRandomValues(new Uint8Array(8));
  const letters = [...raw].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}

/** A name the agent can say: lowercase letters, digits and hyphens. */
function slug(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/\.local$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || "computer";
}

const text = (value: unknown, limit: number): string | undefined =>
  typeof value === "string" && value.trim() !== "" && value.length <= limit
    ? value.trim()
    : undefined;

const normalizeCode = (code: string) => code.trim().toUpperCase();

/**
 * Whether the program on a paired computer is connected. A link that cannot be asked counts as
 * not connected: this is for showing, and must not fail what shows it.
 */
export async function isOnline(links: Links | null, computerId: string): Promise<boolean> {
  if (links === null) return false;
  try {
    return (await linkStatus(links.get(computerId) as never)).online === true;
  } catch {
    return false;
  }
}

/**
 * What a machine's daemon said of itself when it last connected, and whether it is connected
 * now. Like `isOnline`, it is for showing and never fails what shows it.
 */
export async function linkReport(
  links: Links | null,
  computerId: string,
): Promise<{
  online: boolean;
  report?: MachineReport;
  readOnly?: boolean;
  daemon?: Machine["daemon"];
}> {
  if (links === null) return { online: false };
  try {
    const { online, hello, daemon } = await linkStatus(links.get(computerId) as never);
    if (hello === null || hello === undefined) return { online: online === true };
    return {
      online: online === true,
      readOnly: hello.readOnly === true,
      ...(daemon === undefined ? {} : { daemon }),
      report: {
        platform: hello.platform,
        arch: hello.arch ?? "unknown",
        home: hello.home,
        // A daemon from before it said what it can do is on a real system, and that is all.
        capabilities: hello.capabilities ?? {
          realPrograms: true,
          pty: false,
          ports: false,
          screen: false,
          browser: false,
        },
      },
    };
  } catch {
    return { online: false };
  }
}

/**
 * "Your computer": a place a person brings by running the daemon on it and confirming a code.
 * There is nothing for the app to call, only what to tell them to run.
 */
export const pairedConnector: EnrolledConnector = {
  id: PAIRED,
  label: "Your computer",
  description: "A person's own computer, connected by the program they run on it.",
  traits: OWN_COMPUTER,
  instructions: (origin) => `curl -fsSL ${origin.replace(/\/+$/, "")}/install.sh | sh`,
};

/**
 * A machine as it is reached through the link its daemon holds: a paired laptop and a sandbox
 * at a provider alike. The machine behind `id` is whichever daemon holds that machine's token.
 */
export function linkSandbox(
  links: Links,
  id: string,
  machine: { name: string; home: string | null },
): Sandbox {
  const link = links.get(id);
  return computerSandbox({
    id,
    home: machine.home ?? "/",
    link: {
      // "The computer is offline" does not say which, and a thread may have several.
      fetch: async (request: Request) => {
        const response = await link.fetch(request);
        if (response.status !== 503) return response;
        const failure = (await response
          .clone()
          .json()
          .catch(() => ({}))) as {
          code?: string;
        };
        if (failure.code !== undefined && failure.code !== "offline") return response;
        return Response.json(
          {
            ...failure,
            error: `${machine.name} is not connected: the program that connects it is not running there, or the machine was removed.`,
          },
          { status: 503 },
        );
      },
    } as never,
  });
}

/**
 * The operations that pair a computer and look after it once paired. `describe` reads a
 * computer back as the machine it is put to people as.
 */
export function implementPairing(
  bb: TrustedServerApi,
  db: Database,
  describe: (id: string) => Promise<Machine | undefined>,
  /** What the rules go by, for a machine by id. Undefined when there is none. */
  ruled: (id: string) => Promise<Ruled | undefined>,
  links: Links | null,
): void {
  /** A person's machines: the ones with a person to ask, whatever connector brought them. */
  const personsOwn = async (ids: readonly { id: string }[]) => {
    const own: string[] = [];
    for (const { id } of ids) {
      const machine = await ruled(id);
      if (machine !== undefined && rules.hasAPersonToAsk(machine)) own.push(id);
    }
    return own;
  };
  bb.implement(machines.pairStart, async (input) => {
    const hostname = text(input.hostname, 200);
    const platform = text(input.platform, 40);
    const home = text(input.home, 1000);
    if (hostname === undefined || platform === undefined || home === undefined) {
      fail("invalid", "hostname, platform and home are required");
    }
    const now = bb.now();
    await db.run("DELETE FROM docode_pair_requests WHERE expires_at < ?", now);
    const pending = await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM docode_pair_requests");
    if ((pending?.n ?? 0) >= MAX_PENDING_PAIRINGS) {
      fail(
        "unavailable",
        "Too many computers are waiting to be paired. Try again in a few minutes.",
      );
    }
    const code = randomCode();
    // Only its hash is kept: whoever reads the database cannot collect a token with it.
    const pollToken = randomToken();
    await db.run(
      `INSERT INTO docode_pair_requests
         (code, poll_hash, name, platform, hostname, home, read_only, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      code,
      await sha256(pollToken),
      slug(text(input.name, 80) ?? hostname!),
      platform!,
      hostname!,
      home!,
      input.readOnly === true ? 1 : 0,
      now,
      now + PAIRING_TTL_MS,
    );
    return {
      code,
      pollToken,
      verifyUrl: `${input.origin.replace(/\/+$/, "")}/pair?code=${code}`,
      expiresAt: now + PAIRING_TTL_MS,
    };
  });

  bb.implement(machines.pairPoll, async (input) => {
    if (typeof input.pollToken !== "string") fail("invalid", "pollToken is required");
    const row = await db.get<PairRow>(
      "SELECT * FROM docode_pair_requests WHERE poll_hash = ?",
      await sha256(input.pollToken as string),
    );
    if (row === undefined || row.expires_at < bb.now()) return { status: "expired" as const };
    if (row.computer_id === null) return { status: "pending" as const };
    const token = `${TOKEN_PREFIX}${randomToken()}`;
    const hash = await sha256(token);
    // The request goes with the answer, so the token is handed over once and never again.
    await db.batch([
      {
        sql: "UPDATE docode_computers SET token_hash = ? WHERE id = ? AND token_hash IS NULL",
        params: [hash, row.computer_id],
      },
      { sql: "DELETE FROM docode_pair_requests WHERE code = ?", params: [row.code] },
    ]);
    const computer = await db.get<{ id: string; name: string; token_hash: string | null }>(
      "SELECT id, name, token_hash FROM docode_computers WHERE id = ?",
      row.computer_id,
    );
    // Removed meanwhile, or another poll of the same request got there first.
    if (computer === undefined || computer.token_hash !== hash) {
      return { status: "expired" as const };
    }
    return { status: "approved" as const, computerId: computer.id, name: computer.name, token };
  });

  bb.implement(machines.daemonAuth, async ({ token }) => {
    if (!token.startsWith(TOKEN_PREFIX)) return { computerId: null };
    // Only a machine reached through its daemon ever has a token, whoever made it.
    const row = await db.get<{ id: string }>(
      "SELECT id FROM docode_computers WHERE token_hash = ?",
      await sha256(token),
    );
    return { computerId: row?.id ?? null };
  });

  const pendingOf = async (code: string): Promise<PairRow> => {
    const row = await db.get<PairRow>(
      "SELECT * FROM docode_pair_requests WHERE code = ? AND expires_at >= ? AND computer_id IS NULL",
      normalizeCode(code),
      bb.now(),
    );
    if (row === undefined) fail("not_found", "That code is not valid or has expired.");
    return row!;
  };

  /**
   * A name nothing else answers to where this computer can be named: among the machines of its
   * workspace, and among its owner's other computers, which follow the owner everywhere.
   */
  const freeName = async (
    workspaceId: string,
    ownerId: string,
    wanted: string,
    except = "",
  ): Promise<string> => {
    const taken = new Set(
      (
        await db.all<{ name: string }>(
          // A person's machines follow them everywhere; a name clashing with another of
          // the owner's machines elsewhere is avoided too, which costs nothing.
          `SELECT name FROM docode_computers
            WHERE id != ? AND (workspace_id = ? OR owner_id = ?)`,
          except,
          workspaceId,
          ownerId,
        )
      ).map((row) => row.name.toLowerCase()),
    );
    let name = wanted;
    for (let suffix = 2; taken.has(name.toLowerCase()); suffix++) name = `${wanted}-${suffix}`;
    return name;
  };

  bb.implement(machines.pairing, async ({ code }, { caller }) => {
    if (caller.user === null) throw new OpError("forbidden", "Sign in to pair a computer");
    const row = await pendingOf(code);
    return {
      code: row.code,
      name: row.name,
      platform: row.platform,
      hostname: row.hostname,
      home: row.home,
      readOnly: row.read_only === 1,
    };
  });

  bb.implement(machines.pair, async (input, { caller }) => {
    const workspaceId = caller.workspace;
    const owner = caller.user;
    if (workspaceId === null || owner === null) {
      throw new OpError(
        "forbidden",
        "A computer is paired by a person, into one of their workspaces",
      );
    }
    const row = await pendingOf(input.code);
    const owned = await personsOwn(
      await db.all<{ id: string }>("SELECT id FROM docode_computers WHERE owner_id = ?", owner),
    );
    if (owned.length >= MAX_COMPUTERS_PER_USER) {
      fail("conflict", `You already have ${MAX_COMPUTERS_PER_USER} computers. Remove one first.`);
    }
    const id = crypto.randomUUID();
    const name = await freeName(workspaceId, owner, slug(input.name ?? row.name));
    // Both or neither: a request marked confirmed must have its computer, and the other way
    // round. The token is not made here. The program collects it with the secret only it has.
    await db.batch([
      {
        sql: `INSERT INTO docode_computers (id, owner_id, workspace_id, kind, name, platform, hostname,
                home, read_only, shared, created_at)
              VALUES (?, ?, ?, '${PAIRED}', ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          id,
          owner,
          workspaceId,
          name,
          row.platform,
          row.hostname,
          row.home,
          row.read_only,
          input.shared === true ? 1 : 0,
          bb.now(),
        ],
      },
      {
        sql: "UPDATE docode_pair_requests SET computer_id = ? WHERE code = ? AND computer_id IS NULL",
        params: [id, row.code],
      },
    ]);
    const confirmed = await db.get<{ computer_id: string | null }>(
      "SELECT computer_id FROM docode_pair_requests WHERE code = ?",
      row.code,
    );
    if (confirmed?.computer_id !== id) {
      // Somebody else confirmed the same code in the same moment: theirs stands.
      await db.run("DELETE FROM docode_computers WHERE id = ?", id);
      fail("not_found", "That code is not valid or has expired.");
    }
    bb.changed(machines.list);
    return (await describe(id))!;
  });

  bb.implement(machines.update, async (input, { caller }) => {
    const row = await db.get<OwnedRow>(
      "SELECT id, owner_id, workspace_id, kind, name FROM docode_computers WHERE id = ?",
      input.machineId,
    );
    // Somebody else's unshared computer is not theirs to know of.
    if (
      row === undefined ||
      caller.user === null ||
      (row.owner_id !== caller.user &&
        (await roleIn(db as never, caller.user, row.workspace_id)) === undefined)
    ) {
      fail("not_found", "There is no such machine");
    }
    const machine = await ruled(row!.id);
    if (machine === undefined || !rules.hasAPersonToAsk(machine)) {
      fail("invalid", "Only a paired computer can be renamed or shared");
    }
    if (row!.owner_id !== caller.user) {
      throw new OpError("forbidden", "Only whoever paired a computer can rename or share it");
    }
    if (input.name !== undefined) {
      const wanted = slug(input.name);
      const name = await freeName(row!.workspace_id, row!.owner_id, wanted, row!.id);
      if (name !== wanted) fail("conflict", `There is already a machine called "${wanted}"`);
      await db.run("UPDATE docode_computers SET name = ? WHERE id = ?", name, row!.id);
    }
    if (input.shared !== undefined) {
      await db.run(
        "UPDATE docode_computers SET shared = ? WHERE id = ?",
        input.shared ? 1 : 0,
        row!.id,
      );
    }
    if (input.workspaceId !== undefined && input.workspaceId !== row!.workspace_id) {
      // Only to a workspace its owner is in, and never one they could not have paired it in.
      if ((await roleIn(db as never, caller.user!, input.workspaceId)) === undefined) {
        fail("not_found", "There is no such workspace");
      }
      const kept = await db.get<{ name: string }>(
        "SELECT name FROM docode_computers WHERE id = ?",
        row!.id,
      );
      const name = await freeName(input.workspaceId, row!.owner_id, kept!.name, row!.id);
      if (name !== kept!.name) {
        fail(
          "conflict",
          `There is already a machine called "${kept!.name}" in that workspace: rename one first.`,
        );
      }
      // The people of the new workspace were never asked: it is its owner's alone again.
      await db.run(
        "UPDATE docode_computers SET workspace_id = ?, shared = 0 WHERE id = ?",
        input.workspaceId,
        row!.id,
      );
    }
    bb.changed(machines.list);
    return (await describe(row!.id))!;
  });

  bb.implement(machines.updateDaemon, async ({ machineId }, { caller }) => {
    const row = await db.get<OwnedRow>(
      "SELECT id, owner_id, workspace_id, kind, name FROM docode_computers WHERE id = ?",
      machineId,
    );
    // As with renaming: somebody else's unshared computer is not theirs to know of.
    if (
      row === undefined ||
      caller.user === null ||
      (row.owner_id !== caller.user &&
        (await roleIn(db as never, caller.user, row.workspace_id)) === undefined)
    ) {
      fail("not_found", "There is no such machine");
    }
    const machine = await ruled(row!.id);
    if (machine === undefined || !rules.hasAPersonToAsk(machine)) {
      fail("invalid", "Only a paired computer's daemon can be told to update");
    }
    if (row!.owner_id !== caller.user) {
      throw new OpError("forbidden", "Only whoever paired a computer can update its daemon");
    }
    return { told: await tellToUpdate(links, row!.id) };
  });
}

/**
 * Tell a computer's daemon to look for a newer one now. Resolves with whether it was told: one
 * that is not connected, or does not keep itself up to date, is not.
 */
async function tellToUpdate(links: Links | null, computerId: string): Promise<boolean> {
  if (links === null) return false;
  try {
    const answer = await links
      .get(computerId)
      .fetch(new Request("http://computer/update", { method: "POST" }));
    return ((await answer.json()) as { told?: boolean }).told === true;
  } catch {
    return false;
  }
}

/**
 * Cut a removed computer off. Its row, and with it its token, is already gone, so it could not
 * connect again; this closes the connection it has, and has its link refuse it from now on.
 */
export async function revokeLink(links: Links | null, computerId: string): Promise<void> {
  await links
    ?.get(computerId)
    .fetch(new Request("http://computer/revoke", { method: "POST" }))
    .catch(() => {});
}
