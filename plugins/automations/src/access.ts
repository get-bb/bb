import type { Client, People } from "@get-bb/plugin";
import { Refusal } from "@get-bb/plugin/server";
import {
  getAutomationForProject,
  type AutomationRow,
  type Db,
} from "./data.js";
import type { AutomationService } from "./service.js";

type Input = { projectId: string; automationId: string };

const notFound = () => new Error("Automation not found");

/**
 * The service for whoever calls it. An automation belongs to the person who made
 * it, and runs with their rights. Others can't see it, except people who may see
 * everything in this bb: they can also stop and delete it.
 */
export function accessibleService(
  people: Client<typeof People>,
  db: Db,
  service: AutomationService,
): AutomationService {
  async function asking() {
    const me = await people.me();
    return {
      seesAll: me === null || (await people.role("bb")) === "admin",
      isMine: ({ userId }: Pick<AutomationRow, "userId">) =>
        me === null || (userId === null ? me.isOwner : userId === me.id),
    };
  }
  const rowOf = (input: Input) => getAutomationForProject(db, input);

  async function requireSeen(input: Input): Promise<AutomationRow> {
    const { isMine, seesAll } = await asking();
    const row = rowOf(input);
    if (row === null || !(seesAll || isMine(row))) throw notFound();
    return row;
  }
  async function requireMine(input: Input): Promise<AutomationRow> {
    const { isMine, seesAll } = await asking();
    const row = rowOf(input);
    if (row === null || !(seesAll || isMine(row))) throw notFound();
    if (!isMine(row))
      throw new Refusal({
        code: "forbidden",
        message:
          "Only the person who made this automation can change or run it",
      });
    return row;
  }

  return {
    async overview() {
      const { isMine, seesAll } = await asking();
      const [{ automations }, everyone] = await Promise.all([
        service.overview(),
        people.list({ removed: true }),
      ]);
      const names = new Map(everyone.map(({ id, name }) => [id, name]));
      const owner = everyone.find((person) => person.isOwner);
      return {
        automations: automations.flatMap((entry) => {
          const row = rowOf({
            projectId: entry.project.id,
            automationId: entry.automation.id,
          });
          if (row === null) return [];
          if (isMine(row)) return [entry];
          if (!seesAll) return [];
          const person =
            row.userId === null ? owner?.name : names.get(row.userId);
          return [{ ...entry, person: person ?? "Someone who left" }];
        }),
      };
    },
    async list(input) {
      const { isMine, seesAll } = await asking();
      const automations = await service.list(input);
      return seesAll
        ? automations
        : automations.filter(({ id, projectId }) => {
            const row = rowOf({ projectId, automationId: id });
            return row !== null && isMine(row);
          });
    },
    async get(input) {
      await requireSeen(input);
      return service.get(input);
    },
    async runs(input) {
      await requireSeen(input);
      return service.runs(input);
    },
    async create(input) {
      const me = await people.me();
      await people.require("editor", { project: input.projectId });
      // A script runs on the server itself, where the whole bb is in reach.
      if (input.execution.mode === "script") await people.requireOwner();
      return service.create(input, me === null || me.isOwner ? null : me.id);
    },
    async update(input) {
      await requireMine(input);
      if (input.script !== undefined || input.execution?.mode === "script")
        await people.requireOwner();
      return service.update(input);
    },
    async pause(input) {
      await requireSeen(input);
      return service.pause(input);
    },
    async resume(input) {
      await requireMine(input);
      return service.resume(input);
    },
    async run(input) {
      await requireMine(input);
      return service.run(input);
    },
    async delete(input) {
      await requireSeen(input);
      return service.delete(input);
    },
  };
}
