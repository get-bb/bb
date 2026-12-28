import { getOwnerUserId, getPerson, isPresent, listPeople } from "@bb/db";
import type { DbConnection, PersonRow } from "@bb/db";
import {
  experimental_PluginRpcRefusal as Refusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { ApiError } from "../../errors.js";
import {
  callerOf,
  requireRole,
  roleOn,
  type Caller,
} from "../access/access-check.js";
import { principalOf } from "../access/principal.js";
import { currentActor, runFor } from "./plugin-actor.js";

type People = BbPluginApi["internal_DO_NOT_USE_people"];
type Place = Parameters<People["role"]>[0];

const levels = {
  thread: "thread",
  project: "project",
  environment: "environment",
  machine: "host",
} as const;

function targetOf(place: Place) {
  if (place === "bb") return { on: "server", id: "" } as const;
  const [name, id] = Object.entries(place)[0] ?? [];
  const on = levels[name as keyof typeof levels];
  if (on === undefined || typeof id !== "string" || id === "")
    throw new TypeError(
      'A place is "bb", or one ID such as { thread: "thr_123" }',
    );
  return { on, id };
}

export function createPluginPeople(
  db: DbConnection,
  assertLive: () => void,
): People {
  function caller(): Caller | null {
    assertLive();
    const actor = currentActor();
    return actor === null ? null : callerOf(db, principalOf(db, actor));
  }
  const personOf = (row: PersonRow) => ({
    id: row.id,
    name: row.displayName,
    isOwner: row.isOwner,
  });
  return {
    async me() {
      const asking = caller();
      if (asking === null) return null;
      if (asking.limited && asking.principal.kind === "agent")
        throw new Refusal({
          code: "forbidden",
          message:
            "This is something of one person, and several people can write in this thread",
        });
      const row = getPerson(db, asking.reach.userId);
      return row === null ? null : personOf(row);
    },
    async list(options) {
      assertLive();
      return listPeople(db)
        .filter((row) => options?.removed === true || row.removedAt === null)
        .map(personOf);
    },
    async role(place) {
      const asking = caller();
      const { on, id } = targetOf(place);
      if (asking === null || !asking.limited) return "admin";
      return roleOn(db, asking.reach, on, id);
    },
    async require(role, place) {
      const asking = caller();
      const { on, id } = targetOf(place);
      if (asking === null) return;
      try {
        requireRole(db, asking, role, on, id);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        throw new Refusal({
          code: error.status === 404 ? "not_found" : "forbidden",
          message: error.message,
        });
      }
    },
    async actAs(personId, run) {
      assertLive();
      if (personId !== getOwnerUserId(db) && !isPresent(db, personId))
        throw new Refusal({
          code: "forbidden",
          message: "This person no longer uses this bb",
        });
      return runFor({ kind: "person", userId: personId }, run);
    },
  };
}
