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
import { catalogOperationName } from "@do-code/protocol";

/** The API's name: what a page names when it calls. */
export const API_NAME = "app.bb.docode";

/**
 * What a page calls to draw the Inbox and one thread and to work in it: the thread directory and
 * the thread itself, the person and the workspace, and the features of this slice (approvals,
 * resources, the thread's own built-in shell). A shared thread is the workspace's: every member
 * writes in it. A private one is its owner's and the people they invite (its collaborators).
 *
 * Model sign-ins (`model-access.*`): a person's own, which serve only what they ask, and a
 * workspace's, which its owner or an admin signs in and every member's requests run on. A
 * thread's model is changed with `threads.configure`. Not served: the models a deployment adds
 * for the email addresses it names (`DOCODE_EXTRA_MODELS_FOR`, left out in `main.ts`), since an
 * email here is not one anybody checked.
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
  "threads.configure",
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
  "model-access.providers",
  "model-access.list",
  "model-access.startSignIn",
  "model-access.signIn",
  "model-access.completeSignIn",
  "model-access.cancelSignIn",
  "model-access.setKey",
  "model-access.signOut",
  "model-access.updateAccount",
  "model-access.accounts",
  "model-access.choose",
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

/**
 * The operations this slice serves, each under its name in the catalog
 * (`catalogOperationName`: `model-access.list` is `modelAccess.list`).
 */
export const servedOperations = (): Op[] => {
  const all = allOperations();
  const named = new Set<string>();
  return SERVED.map((name) => {
    const op = all.get(name);
    if (op === undefined || op.internal) throw new Error(`${name} is not an operation to serve.`);
    const catalogName = catalogOperationName(name);
    if (named.has(catalogName))
      throw new Error(`Two operations are ${catalogName} in the catalog.`);
    named.add(catalogName);
    return { ...op, name: catalogName };
  });
};

/** Do Code's name of each operation served, by its name in the catalog. */
export const servedNames = (): ReadonlyMap<string, string> =>
  new Map(SERVED.map((name) => [catalogOperationName(name), name]));
