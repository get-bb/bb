import { AsyncLocalStorage } from "node:async_hooks";
import {
  experimental_PluginRpcRefusal as Refusal,
  type PluginAccessRole,
} from "../rpc-contract.js";
import type { People, Person, Place } from "../people.js";

const strength = { viewer: 0, editor: 1, admin: 2 } as const;

/** Other people who use this fake bb. At first there is only its owner. */
export interface FakePeople {
  /** Every call is the owner's, unless `as` says otherwise. */
  readonly owner: Person;
  /**
   * Add someone. Their roles are by the ID of a thread, a project, an
   * environment or a machine, and `bb` is the role on everything.
   */
  add(name: string, roles?: Readonly<Record<string, PluginAccessRole>>): Person;
  /** Make the calls in `run` as this person, also answers to a form. */
  as<T>(person: Person, run: () => Promise<T>): Promise<T>;
  /** What `experimental_tunnelAccounts` answers. */
  tunnelAccounts: { accountIds: string[]; acceptsJoins: boolean };
}

export function createFakePeople(): {
  harness: FakePeople;
  service: People;
  /** The person that `as` or `actAs` set, if any. */
  asking(): Person | undefined;
} {
  const owner: Person = { id: "usr_fake_owner", name: "Owner", isOwner: true };
  const others = new Map<
    string,
    { person: Person; roles: Readonly<Record<string, PluginAccessRole>> }
  >();
  const asking = new AsyncLocalStorage<Person>();
  const me = () => asking.getStore() ?? owner;
  const roleOn = (place: Place): PluginAccessRole | null => {
    const roles = others.get(me().id)?.roles;
    if (roles === undefined) return "admin";
    const id = place === "bb" ? "bb" : Object.values(place)[0];
    return roles[id as string] ?? roles.bb ?? null;
  };
  const service: People = {
    me: async () => me(),
    list: async () => [owner, ...[...others.values()].map((o) => o.person)],
    role: async (place) => roleOn(place),
    async require(role, place) {
      const has = roleOn(place);
      if (has === null)
        throw new Refusal({ code: "not_found", message: "Not found" });
      if (strength[has] < strength[role])
        throw new Refusal({
          code: "forbidden",
          message: `This needs the ${role} role`,
        });
    },
    async requireOwner() {
      if (!me().isOwner)
        throw new Refusal({
          code: "forbidden",
          message: "This is only for the owner of this bb",
        });
    },
    actAs(personId, run) {
      if (typeof personId !== "string") return run();
      const person =
        personId === owner.id ? owner : others.get(personId)?.person;
      if (person === undefined)
        throw new Refusal({
          code: "forbidden",
          message: "This person no longer uses this bb",
        });
      return asking.run(person, run);
    },
  };
  return {
    asking: () => asking.getStore(),
    service,
    harness: {
      owner,
      add(name, roles = {}) {
        const person = {
          id: `usr_fake_${others.size + 1}`,
          name,
          isOwner: false,
        };
        others.set(person.id, { person, roles });
        return person;
      },
      as: (person, run) => asking.run(person, run),
      tunnelAccounts: { accountIds: [], acceptsJoins: false },
    },
  };
}
