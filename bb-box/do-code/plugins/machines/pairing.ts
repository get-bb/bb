import { fail, OpError } from "@do-code/plugin";
import type { TrustedServerApi } from "@do-code/plugin/trusted";
import type { ConnectorTraits, HeldComputer, HeldComputers } from "./connector.ts";
import { type Machine, machines } from "./contract.ts";

/** A connector whose computers another app holds, and pairs and looks after. */
type Holder = { id: string; traits: ConnectorTraits; held: HeldComputers };
/** What pairing asks of the computers held elsewhere: done there, for the person calling. */
export type HeldElsewhere = {
  /** The holder computers are paired with, where there is one. */
  first(): Holder | undefined;
  /** The holder of a machine by its id, and its key there. */
  of(machineId: string): (Holder & { key: string }) | undefined;
  machine(holder: Holder, one: HeldComputer): Promise<Machine>;
  person(caller: { user: string | null }): string;
};

/**
 * The operations that pair a person's computer and look after it once paired. Do Code keeps no
 * computer of a person's itself: they are held by another app (bb box's Machines), which pairs
 * them and looks after them, for the person calling. Without one, nothing is paired here.
 */
export function implementPairing(bb: TrustedServerApi, elsewhere: HeldElsewhere): void {
  const holder = () => {
    const found = elsewhere.first();
    if (found === undefined) fail("unavailable", "This server pairs no computers.");
    return found!;
  };
  /** The holder of a computer by its id, or not found: Do Code keeps none of its own. */
  const holderOf = (machineId: string) => {
    const found = elsewhere.of(machineId);
    if (found === undefined) fail("not_found", "There is no such machine");
    return found!;
  };

  bb.implement(machines.pairing, async ({ code }, { caller }) => {
    if (caller.user === null) throw new OpError("forbidden", "Sign in to pair a computer");
    return holder().held.pairing(code, caller.user);
  });

  bb.implement(machines.pair, async (input, { caller }) => {
    const owner = caller.user;
    if (owner === null) throw new OpError("forbidden", "A computer is paired by a person");
    const at = holder();
    const one = await at.held.pair(
      {
        code: input.code,
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.shared === undefined ? {} : { shared: input.shared }),
      },
      owner,
    );
    bb.changed(machines.list);
    return elsewhere.machine(at, one);
  });

  bb.implement(machines.update, async (input, { caller }) => {
    const at = holderOf(input.machineId);
    const one = await at.held.update(
      at.key,
      {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.shared === undefined ? {} : { shared: input.shared }),
        ...(input.readOnly === undefined ? {} : { readOnly: input.readOnly }),
      },
      elsewhere.person(caller),
    );
    bb.changed(machines.list);
    return elsewhere.machine(at, one);
  });

  bb.implement(machines.updateDaemon, async ({ machineId }, { caller }) => {
    const at = holderOf(machineId);
    return { told: await at.held.updateDaemon(at.key, elsewhere.person(caller)) };
  });
}
