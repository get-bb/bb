/**
 * The topic `computers`: a word to look again, told to each member who may see a computer when
 * something of it changes that a page shows (its name, sharing, read-only, its daemon, online or
 * not), keyed by the member, who alone follows her key (`keys: "own"`). Someone who could see it
 * and no longer can is told it is `removed`, as is everyone when it is. An app's own computer
 * is told to nobody: no member's page lists it as hers.
 *
 * Best effort: a word that is not told leaves a page to read again when it is next looked at.
 * One not told because Machines is stopping (`stopTelling`), or because the platform is
 * (`PlatformStopping`: Machines is told to stop next), is not worth a line: every link closes
 * then.
 */
import { members, PlatformStopping, publish } from "@bb-box/app-kit";
import { machinesApi } from "./api.ts";
import type { MachineRow, StoreShape } from "./store.ts";

let stopping = false;
/** Machines is stopping: what is not told from now on is not said in the log. */
export const stopTelling = () => {
  stopping = true;
};

/** The members who may see a computer, as a page of theirs lists it. */
export const seers = async (store: StoreShape, row: MachineRow | undefined) => {
  const found = new Set<string>();
  if (row === undefined || row.app !== null) return found;
  // What the store says is read now, before anything changes it.
  if (row.owner !== null) found.add(row.owner);
  for (const { member } of store.all<{ member: string }>(
    "select member from share where machine = ?",
    row.id,
  )) {
    found.add(member);
  }
  if (row.shared === 1) {
    for (const member of await members()) found.add(member.id);
  }
  return found;
};

/**
 * Tell whoever may see the computer now that it changed, and whoever could see it `before` (as
 * `seers` found, asked before the change) and no longer can that it is gone from their list.
 */
export const tell = (
  store: StoreShape,
  machine: string,
  before: Promise<ReadonlySet<string>> = Promise.resolve(new Set()),
) =>
  void (async () => {
    store.run(
      "update machine set changed_at = ? where id = ?",
      Date.now(),
      machine,
    );
    const now = await seers(store, store.machine(machine));
    const then = await before;
    const told = [
      ...[...now].map((member) => ({ member, type: "changed" as const })),
      ...[...then]
        .filter((member) => !now.has(member))
        .map((member) => ({ member, type: "removed" as const })),
    ];
    await Promise.all(
      told.map(({ member, type }) =>
        publish(machinesApi, "computers", member, { type, machine }),
      ),
    );
  })().catch((error: unknown) => {
    if (!stopping && !(error instanceof PlatformStopping)) {
      console.error(
        `A change of ${machine} was not told to every page: ${String(error)}`,
      );
    }
  });
