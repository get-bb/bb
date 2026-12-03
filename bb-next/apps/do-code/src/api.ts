/**
 * Which of Do Code's operations a page reaches through the platform in this slice of the port,
 * and where their contracts are. The catalog (`api.json`) is made from these by
 * `scripts/catalog.ts`; an operation that is not listed is not served yet.
 */
import {
  audit,
  models,
  type Op,
  pages,
  push,
  threads,
  timeline,
  uploads,
  users,
  workspaces,
} from "@do-code/plugin";
import { nodeBuiltinPlugins } from "@do-code/builtin-plugins/node";

/** The API's name: what a page names when it calls. */
export const API_NAME = "app.bb.docode";

/**
 * What a page calls to draw the Inbox and one thread and to work in it: the thread directory and
 * the thread itself, the person and the workspace, and the features of this slice (approvals,
 * resources, the thread's own built-in shell). A shared thread is the workspace's: every member
 * writes in it. A private one is its owner's and the people they invite (its collaborators).
 */
export const SERVED: readonly string[] = [
  "workspaces.list",
  "workspaces.settings",
  "workspaces.setSettings",
  "users.current",
  "users.updateDefaults",
  "users.home",
  "users.setHome",
  "users.appSettings",
  "users.saveAppSettings",
  "models.list",
  "tools.list",
  "tools.thread",
  "threads.list",
  "threads.create",
  "threads.get",
  "threads.access",
  "threads.state",
  "threads.flight",
  "threads.send",
  "threads.stop",
  "threads.visit",
  "threads.markRead",
  "threads.collaborators",
  "threads.addCollaborator",
  "threads.removeCollaborator",
  "approvals.rules",
  "approvals.setRules",
  "approvals.answer",
  "resources.list",
  "resources.track",
  "resources.untrack",
  "resources.refresh",
  "resources.act",
  "resources.owned",
  "resources.cleanup",
  "machines.list",
  "machines.current",
];

/** Every operation Do Code declares, by name: core's and its features'. */
export const allOperations = (): ReadonlyMap<string, Op> => {
  const contracts: Readonly<Record<string, unknown>>[] = [
    workspaces,
    threads,
    models,
    users,
    push,
    audit,
    timeline,
    pages,
    uploads,
  ];
  for (const plugin of nodeBuiltinPlugins) contracts.push(...(plugin.contracts ?? []));
  const ops = new Map<string, Op>();
  for (const contract of contracts) {
    for (const member of Object.values(contract)) {
      const op = member as Op;
      if (op.type === "op" && !ops.has(op.name)) ops.set(op.name, op);
    }
  }
  return ops;
};

/** The operations this slice serves. */
export const servedOperations = (): Op[] => {
  const all = allOperations();
  return SERVED.map((name) => {
    const op = all.get(name);
    if (op === undefined || op.internal) throw new Error(`${name} is not an operation to serve.`);
    return op;
  });
};
