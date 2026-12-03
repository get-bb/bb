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
  server,
  threads,
  timeline,
  uploads,
  users,
} from "@do-code/plugin";
import { nodeBuiltinPlugins } from "@do-code/builtin-plugins/node";
import { catalogOperationName } from "@do-code/protocol";

/** The API's name: what a page names when it calls. */
export const API_NAME = "app.bb.docode";

/**
 * What a page calls to draw the Inbox and one thread and to work in it: the thread directory and
 * the thread itself, the people and the server's settings, and the features of this slice
 * (approvals, resources, the thread's computer). Computers, which Machines holds: a person's own
 * and those shared with them listed, one paired by its code, renamed, shared with everyone or
 * with one member, made read-only, removed, its daemon told to update. A thread's panels on the
 * computer it works on: its terminals, its files listed, searched and read, and a worktree's or
 * repository's state, diff and a file at a revision. A thread as Do Code has it: renamed
 * or titled again, pinned, archived, settled, snoozed, marked unread, watched, deleted, made
 * private or shared, its queue changed and its older messages read; and what a person's page
 * keeps across a reload (`users.kept`, `users.keep`), since a frame has no storage of its own.
 * Uploads (`uploads.*`), and links to what a thread shows: a picture or a file of a message, a
 * visual in its timeline and the panels pinned beside it (`pages.*`, `visuals.*`, `panels.*`),
 * each served by a link signed for the person on the app's open routes. The rest of the
 * agent: memory and skills (a person's own, and the server's), usage and its limits (the
 * owner's to set), sub-threads, the search of what was said, stored credentials, GitHub,
 * schedules, and the answers to what the agent asks. A person's own credentials and GitHub serve
 * only their own requests; a schedule's prompt and check are its maker's alone to change. A
 * shared thread is every member's: every member writes in it. A private one is its owner's and
 * the people they invite (its collaborators). Do Code has no workspace of its own: the server is
 * the one the platform runs it in, and a person's own things are kept for them on it.
 *
 * Model sign-ins (`model-access.*`): a person's own, which serve only what they ask, and the
 * server's, which its owner signs in and every member's requests run on. A
 * thread's model is changed with `threads.configure`. Not served: the models a deployment adds
 * for the email addresses it names (`DOCODE_EXTRA_MODELS_FOR`, left out in `main.ts`), since an
 * email here is not one anybody checked.
 */
export const SERVED: readonly string[] = [
  "server.settings",
  "server.setSettings",
  "users.current",
  "users.updateDefaults",
  "users.appSettings",
  "users.saveAppSettings",
  "users.kept",
  "users.keep",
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
  "threads.markUnread",
  "threads.update",
  "threads.archive",
  "threads.unarchive",
  "threads.delete",
  "threads.pin",
  "threads.reorder",
  "threads.settle",
  "threads.snooze",
  "threads.watch",
  "threads.setAutoSettle",
  "threads.history",
  "threads.queueEdit",
  "threads.queueRemove",
  "threads.queueReorder",
  "threads.queuePromote",
  "threads.queueResume",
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
  "machines.install",
  "machines.pairing",
  "machines.pair",
  "machines.update",
  "machines.share",
  "machines.delete",
  "machines.updateDaemon",
  "machines.terminalOpen",
  "machines.terminalWrite",
  "machines.terminalResize",
  "machines.terminalClose",
  "machines.terminalRead",
  "machines.terminalList",
  "machines.listDir",
  "machines.search",
  "machines.readFile",
  "git.status",
  "git.diff",
  "git.fileAt",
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
  "uploads.place",
  "uploads.about",
  "uploads.read",
  "uploads.delete",
  "pages.link",
  "pages.panels",
  "visuals.list",
  "visuals.get",
  "panels.list",
  "panels.page",
  "panels.close",
  "memory.read",
  "memory.setNotes",
  "memory.editNotes",
  "memory.setPlace",
  "memory.removePlace",
  "skills.list",
  "skills.get",
  "skills.save",
  "skills.install",
  "skills.setEnabled",
  "skills.remove",
  "skills.answer",
  "usage.summary",
  "usage.setBudget",
  "usage.setLimits",
  "subthreads.list",
  "subthreads.stop",
  "history.search",
  "history.searchThread",
  "credentials.list",
  "credentials.set",
  "credentials.setInject",
  "credentials.remove",
  "credentials.answer",
  "github.connection",
  "github.connect",
  "github.startConnect",
  "github.pollConnect",
  "github.disconnect",
  "github.pullRequests",
  "github.status",
  "github.push",
  "github.openPullRequest",
  "github.track",
  "github.refresh",
  "schedules.list",
  "schedules.update",
  "schedules.remove",
  "schedules.run",
  "schedules.tryCheck",
  "ask.answer",
  "secrets.answer",
  "keepGoing.spent",
  "usage.left",
];

/** Every operation Do Code declares, by name: core's and its features'. */
export const allOperations = (): ReadonlyMap<string, Op> => {
  const contracts: Readonly<Record<string, unknown>>[] = [
    server,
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
