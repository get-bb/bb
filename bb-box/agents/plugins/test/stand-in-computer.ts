import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { definePlugin } from "@bb-box/agents-plugin";
import type { TrustedServerApi } from "@bb-box/agents-plugin/trusted";
import { localSandbox } from "@bb-box/agents-sandbox/testing";
import { type Machine, machines } from "../machines/contract.ts";
import { DIRECT_SANDBOX, HELD_COMPUTER } from "../machines/providers.ts";
import type { Bb } from "./helpers.ts";

/** The connector tests name in `AGENTS_SANDBOX`: no deployment has it. */
export const STAND_IN = "stand-in";
/** The same, said to have no real programs: for what holds back where there are none. */
export const STAND_IN_BARE = "stand-in-bare";
/** A person's own computer, with their things on it: see `ownComputer`. */
export const STAND_IN_OWN = "stand-in-own";

/**
 * In tests, a computer reached through Machines (bb box's `apps/machines`), played by a folder
 * on this computer (`AGENTS_LOCAL_MACHINES`, else the deployment's data), worked on as it is
 * through the `Sandbox` seam. Every test deployment has it (`helpers.ts`).
 */
export const standInComputerPlugin = definePlugin({
  manifest: {
    id: "machines-stand-in",
    name: "A stand-in computer",
    description: "A folder on this computer, for tests.",
    requires: ["machines"],
    core: true,
  },
  server(bb: TrustedServerApi) {
    const root = resolve(
      bb.env.AGENTS_LOCAL_MACHINES ??
        join(bb.env.AGENTS_DATA_DIR ?? ".data", "machines"),
    );
    const open = (key: string) =>
      localSandbox({
        home: join(root, key.replace(/[^A-Za-z0-9_.-]/g, "_")),
        id: `${STAND_IN}:${key}`,
      });
    bb.add(machines.connector, {
      id: STAND_IN,
      label: "A computer",
      description:
        "A folder on this computer, standing in for a computer in tests.",
      traits: DIRECT_SANDBOX,
      realPrograms: true,
      open,
    });
    bb.add(machines.connector, {
      id: STAND_IN_BARE,
      label: "A computer with no real programs",
      description:
        "The stand-in, said to have no git, package manager or compiler.",
      traits: DIRECT_SANDBOX,
      realPrograms: false,
      lacks: () =>
        bb.env.AGENTS_SANDBOX === STAND_IN_BARE ? undefined : "is for one test",
      open,
    });
    // Never offered, as a person's computer is paired and not added from a list.
    bb.add(machines.connector, {
      id: STAND_IN_OWN,
      label: "A person's computer",
      description:
        "A folder on this computer, standing in for a person's own in tests.",
      traits: HELD_COMPUTER,
      realPrograms: true,
      open: (key, _actor, about) =>
        about?.home == null
          ? undefined
          : localSandbox({ home: about.home, id: `${STAND_IN_OWN}:${key}` }),
    });
  },
});

/**
 * Give `user` a computer of their own called `name`, with their things on it, as a computer
 * held by Machines is to a thread: used only when named, shared with nobody. Its home is a
 * folder of its own. Written straight into the app's records, which is what pairing one did.
 */
export async function ownComputer(
  bb: Bb,
  name: string,
  user = "sawyer",
): Promise<{
  home: string;
  machine: Pick<Machine, "id" | "name">;
  close(): void;
}> {
  const home = mkdtempSync(join(tmpdir(), "agents-own-home-"));
  const id = `own-${name}-${Math.random().toString(36).slice(2, 10)}`;
  // The machines plugin makes its table when it first starts: a call makes sure it has.
  await bb.op("sawyer", "machines.list", {});
  await bb.platform.db.batch([
    {
      sql: `INSERT INTO agents_computers (id, owner_id, kind, name, platform, hostname, home,
              machine_key, read_only, shared, created_at)
            VALUES (?, ?, ?, ?, 'linux', 'test-box', ?, ?, 0, 0, ?)`,
      params: [id, user, STAND_IN_OWN, name, home, id, Date.now()],
    },
    {
      sql: "INSERT INTO machines_facts (id, traits, owner) VALUES (?, ?, ?)",
      params: [id, JSON.stringify(HELD_COMPUTER), `user:${user}`],
    },
  ]);
  return { home, machine: { id, name }, close: () => {} };
}
