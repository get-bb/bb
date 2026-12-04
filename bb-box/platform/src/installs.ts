/**
 * Installing apps (docs/installing-apps.md): which apps the workspace has, their versions, which
 * is live, and the operations that change that while the platform runs. Plain functions over
 * the platform's own services, with no HTTP in them: the shell's routes (http/shell.ts) are thin
 * over these, and so will be the platform's own API (step 2).
 *
 * The record is two tables in platform.sqlite (db.ts, `apps` and `versions`). An app that comes
 * with bb box (a folder of `settings.appsDir`) runs in place, never copied; a version the owner
 * installs is unpacked to `<data>/versions/<id>/<n>/`. The live version and the four newest
 * others of an app the owner installed are kept.
 *
 * One operation at a time: an install waits for the one before it to be over, going live
 * included. A version whose manifest has `build` is built first (builds.ts), outside that turn:
 * builds of different apps run together, and one app's installs take their turn, build and
 * going live included.
 */
import { Context, Effect, Layer, Semaphore } from "effect";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import {
  type App,
  type AppFolder,
  Apps,
  everyApi,
  loadApp,
  loadApps,
  type ManifestHead,
  readManifest,
} from "./apps.ts";
import { Backends } from "./backends.ts";
import { type Built, startBuild } from "./builds.ts";
import { boxAppId } from "./box/api.ts";
import { Db } from "./db.ts";
import { forbidden, invalidInput, notFound, Refused } from "./errors.ts";
import { privateDir } from "./files.ts";
import { Settings } from "./settings.ts";
import { unpack, UnpackRefused } from "./unpack.ts";
import { commitArchive, deleteRepo, mainTip, repoDir } from "./repos.ts";

/** Who asks for a change: a member, by id and role. Only the owner may. */
export interface Asker {
  readonly id: string;
  readonly role: string;
}

/** One version of an app, as the list shows it. */
export interface VersionView {
  readonly n: number;
  /**
   * `bb-box`: came with bb box, run in place. `upload`: a `.tgz` the owner installed. `git`: a
   * commit pushed to `main` of the app's repository (git.ts).
   */
  readonly source: "bb-box" | "upload" | "git";
  /** For a version that came by push: the commit's full hash. */
  readonly commit?: string;
  readonly installedBy: string | null;
  readonly installedAt: number;
  /**
   * `ready` (its files are there), `building` (its build is under way), `refused` (it was not
   * built, or did not go live) or `gone`.
   */
  readonly state: "ready" | "building" | "refused" | "gone";
  /**
   * Why it was refused, with what its backend printed; for one whose build failed, why alone
   * (`build` has what it printed).
   */
  readonly output?: string;
  /** What its build printed, the last 64 KB of it: for a version that was built. */
  readonly build?: string;
}

/** One app, as the list shows it. */
export interface AppView {
  readonly id: string;
  readonly name: string;
  /** The live version's number; null once removed. */
  readonly live: number | null;
  /** Why its live version is not running, when it could not be read at start. */
  readonly problem?: string;
  /** Whether a version of it came with bb box (and so it can be installed again once removed). */
  readonly comesWithBbBox: boolean;
  /**
   * Whether its live version may call every public API in the workspace (`"uses": ["*"]`, page 1),
   * as the person it acts for: shown so that the owner sees which apps reach everything.
   */
  readonly usesEveryApi: boolean;
  /** The apps removed with it: those that use its API, and those that use theirs. */
  readonly dependents: ReadonlyArray<string>;
  /** Newest first. */
  readonly versions: ReadonlyArray<VersionView>;
  /** Whether its own data folder (`<data>/apps/<id>`) is there: kept after a removal. */
  readonly dataKept: boolean;
  /**
   * Whether it has a git repository with a `main` (`<data>/git/<id>.git`): kept after a
   * removal, and installed again from by `installAgain` when no version came with bb box.
   */
  readonly repository: boolean;
}

/** Where a version comes from when it is not an upload: a commit pushed to `main` (git.ts). */
export interface Pushed {
  readonly source: "git";
  /** The commit's full hash. */
  readonly commit: string;
  /** The repository's name: `app.json`'s `id` must be the same. */
  readonly repository: string;
}

/**
 * Told, as it happens, what an install does that takes long: each line its build prints, and a
 * few of the platform's own ("Building Jot version 3."). A push passes them on as `remote:` lines.
 */
export type Heard = (line: string) => void;

/** What an operation that worked did, in a sentence. */
export interface Done {
  readonly app: string;
  readonly version: number | null;
  readonly message: string;
}

export interface InstallsShape {
  /** Every app the workspace has or can install again, with its versions and dependents. */
  readonly list: () => ReadonlyArray<AppView>;
  /** The apps that would be removed with this one (the page warns with them). */
  readonly dependents: (id: string) => ReadonlyArray<string>;
  /**
   * Installs a `.tgz`, read as it arrives (no limit of size), as a new version of the app its
   * `app.json` names, and makes it live: a new app, or a replacement. The same files as the live
   * version are "already live".
   */
  readonly install: (
    archive: AsyncIterable<Uint8Array>,
    by: Asker,
    pushed?: Pushed,
    heard?: Heard,
  ) => Effect.Effect<Done, Refused>;
  /** Makes a version that is there live: going back, or forward again. */
  readonly makeLive: (
    id: string,
    n: number,
    by: Asker,
  ) => Effect.Effect<Done, Refused>;
  /**
   * Removes the app and every app that depends on it. `along` must name exactly those others,
   * or nothing happens and the refusal names them (`removes`).
   */
  readonly remove: (
    id: string,
    along: ReadonlyArray<string>,
    by: Asker,
  ) => Effect.Effect<
    Done & { readonly removed: ReadonlyArray<string> },
    Refused
  >;
  /**
   * Makes the version that came with bb box live again (after a removal, say); for an app with
   * none, installs the tip of `main` of its repository, as a push of it would.
   */
  readonly installAgain: (
    id: string,
    by: Asker,
  ) => Effect.Effect<Done, Refused>;
  /**
   * Deletes a removed app's own data folder and its repository, for good. Refused while the app
   * is installed.
   */
  readonly deleteData: (id: string, by: Asker) => Effect.Effect<Done, Refused>;
}

/** An id an app may have, as a name in a path (apps.ts checks the manifest's). */
const appIdPattern = /^[a-z0-9-]+$/;

/**
 * Why a version cannot run as it is: it has a backend, its `package.json` names dependencies,
 * and there is no `node_modules` beside it, as it was sent or as its build left it. Said before
 * anything is started, rather than as the backend's failure to load what it imports.
 */
export const dependenciesMissing = (folder: AppFolder, dir: string) => {
  if (folder.backend === undefined) return undefined;
  const file = join(dir, "package.json");
  if (!existsSync(file) || existsSync(join(dir, "node_modules")))
    return undefined;
  let names: string[] = [];
  try {
    const json = JSON.parse(readFileSync(file, "utf8")) as unknown;
    const dependencies =
      typeof json === "object" && json !== null
        ? (json as Record<string, unknown>)["dependencies"]
        : undefined;
    if (
      typeof dependencies === "object" &&
      dependencies !== null &&
      !Array.isArray(dependencies)
    )
      names = Object.keys(dependencies);
  } catch {
    // Not JSON: Node will say so when the backend starts; nothing to say here.
    return undefined;
  }
  if (names.length === 0) return undefined;
  const shown =
    names.length > 3
      ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`
      : names.join(", ");
  return folder.build.length === 0
    ? `package.json: it names dependencies (${shown}), and there is no node_modules beside it. Have the box install them: add "build": ["npm install"] to app.json (["npm ci"] with a package-lock.json). Or send node_modules with it.`
    : `package.json: it names dependencies (${shown}), and its build left no node_modules beside it. Install them in the build: "npm install" (or "npm ci" with a package-lock.json) among its commands.`;
};

/** How many versions of an app the owner installed are kept besides the live one. */
export const keptVersions = 4;

interface AppRow {
  readonly id: string;
  readonly live: number | null;
}

interface VersionRow {
  readonly app: string;
  readonly n: number;
  readonly source: "bb-box" | "upload" | "git";
  readonly git_commit: string | null;
  readonly installed_by: string | null;
  readonly installed_at: number;
  readonly digest: string | null;
  readonly state: "ready" | "building" | "refused" | "gone";
  readonly output: string;
  readonly build_output: string;
}

/** A file's sha256, read a piece at a time: an app's file may be larger than memory would like. */
const fileDigest = (file: string) => {
  const hash = createHash("sha256");
  const piece = Buffer.alloc(1024 * 1024);
  const fd = openSync(file, "r");
  try {
    for (;;) {
      const read = readSync(fd, piece, 0, piece.length, null);
      if (read === 0) break;
      hash.update(piece.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
};

/**
 * A digest of a folder's files: each file's path, whether it can be run, and its bytes, in the
 * order of their paths; and each folder's path. Two folders with the same digest hold the same
 * app.
 */
export const folderDigest = (dir: string) => {
  const hash = createHash("sha256");
  const walk = (at: string) => {
    for (const name of readdirSync(join(dir, at)).sort()) {
      const path = at === "" ? name : `${at}/${name}`;
      const stat = statSync(join(dir, path));
      if (stat.isDirectory()) {
        hash.update(`d ${path}\0`);
        walk(path);
      } else {
        const content = fileDigest(join(dir, path));
        hash.update(
          `f ${(stat.mode & 0o111) === 0 ? "-" : "x"} ${path} ${content}\0`,
        );
      }
    }
  };
  walk("");
  return hash.digest("hex");
};

export class Installs extends Context.Service<Installs, InstallsShape>()(
  "bb-box/Installs",
) {
  static readonly layer = Layer.effect(
    Installs,
    Effect.gen(function* () {
      const settings = yield* Settings;
      const db = yield* Db;
      const apps = yield* Apps;
      const backends = yield* Backends;
      const lock = yield* Semaphore.make(1);
      /** Each app's turn: one install of an app at a time, its build and going live included. */
      const turns = new Map<string, Semaphore.Semaphore>();
      /** How many installs of each app hold or wait for its turn. */
      const inTurn = new Map<string, number>();
      /** The builds under way: stopped when the platform stops. */
      const builds = new Set<{ stop: (why: string) => Promise<void> }>();
      /** Set once the platform has begun to stop: no build starts after it. */
      let stopping = false;
      const stopBuilds = () => {
        stopping = true;
        return Promise.all(
          [...builds].map((build) => build.stop("bb box was stopping.")),
        );
      };
      // As the front door begins to close (its drain would wait for a build's answer), and at
      // the latest as this layer ends.
      backends.stopping.addEventListener("abort", () => void stopBuilds());
      yield* Effect.addFinalizer(() => Effect.promise(stopBuilds));
      const versionsDir = join(settings.dataDir, "versions");
      const versionDir = (id: string, n: number) =>
        join(versionsDir, id, String(n));
      /** An app's own data, as its backend is given it (backends.ts): kept when it is removed. */
      const dataDirOf = (id: string) => join(settings.dataDir, "apps", id);
      const bundledFrom = resolve(settings.appsDir, "..");

      const appRow = (id: string) =>
        db.get<AppRow>("select id, live from apps where id = ?", id);
      const versionRows = (id: string) =>
        db.all<VersionRow>(
          "select * from versions where app = ? order by n desc",
          id,
        );
      const versionRow = (id: string, n: number) =>
        db.get<VersionRow>(
          "select * from versions where app = ? and n = ?",
          id,
          n,
        );
      const nextNumber = (id: string) =>
        (db.get<{ n: number | null }>(
          "select max(n) as n from versions where app = ?",
          id,
        )?.n ?? 0) + 1;
      const setLive = (id: string, n: number | null, by: string | null) =>
        db.run(
          "update apps set live = ?, changed_at = ?, changed_by = ? where id = ?",
          n,
          Date.now(),
          by,
          id,
        );
      /** The name an app last went live with: what a removed app is called by. */
      const keepName = (id: string, name: string) =>
        db.run("update apps set name = ? where id = ?", name, id);
      /** What an app is called: as it runs, as it came with bb box, as it last ran, or its id. */
      const nameOf = (id: string) =>
        apps.byId(id)?.name ??
        bundled.get(id)?.name ??
        db.get<{ name: string | null }>(
          "select name from apps where id = ?",
          id,
        )?.name ??
        id;
      const ensureApp = (id: string, by: string | null) =>
        db.run(
          "insert or ignore into apps (id, live, changed_at, changed_by) values (?, null, ?, ?)",
          id,
          Date.now(),
          by,
        );

      // ---- The apps that come with bb box, and what the platform knows ------------------

      /** The apps that come with bb box, as read at start: run in place from the apps folder. */
      const bundled = new Map<string, AppFolder>();
      /** Why the live version of an app could not be read at start, by app. */
      const problems = new Map<string, string>();

      /**
       * The apps that use `id`'s API, and those that use theirs, among the live ones. An app that
       * uses every API (`*`) is not one: it names no API, and goes with none.
       */
      const dependentsOf = (id: string): string[] => {
        const found = new Set<string>();
        const queue = [id];
        while (queue.length > 0) {
          const server = apps.byId(queue.shift()!);
          if (server?.api === undefined) continue;
          for (const other of apps.all) {
            if (other.id === id || found.has(other.id)) continue;
            if (other.uses.includes(server.api.name)) {
              found.add(other.id);
              queue.push(other.id);
            }
          }
        }
        return [...found].sort();
      };

      /** The folder of one version, read and checked, or the sentence that refuses it. */
      const folderOf = (
        id: string,
        row: VersionRow,
      ): { folder: AppFolder; shown: (file: string) => string } | string => {
        if (row.source === "bb-box") {
          const folder = bundled.get(id);
          return folder === undefined
            ? `The apps folder of this bb box no longer has ${id}.`
            : { folder, shown: (file) => relative(bundledFrom, file) };
        }
        const dir = versionDir(id, row.n);
        const loaded = loadApp(dir, dir);
        if (loaded === undefined)
          return `Version ${row.n} of ${id} has no app.json.`;
        if (typeof loaded === "string") return loaded;
        if (loaded.id !== id)
          return `app.json: version ${row.n} of ${id} says its id is "${loaded.id}".`;
        return { folder: loaded, shown: (file) => relative(dir, file) };
      };

      /**
       * The checks against the workspace (docs/installing-apps.md, "Installing and replacing",
       * step 4), for `next` going live in place of the app's live version if it has one.
       */
      const workspaceProblem = (
        next: AppFolder,
        shown: (file: string) => string,
      ): string | undefined => {
        const manifest = shown(join(next.dir, "app.json"));
        const catalog =
          next.apiFile === undefined ? manifest : shown(next.apiFile);
        if (next.api !== undefined) {
          const other = apps.serving(next.api.name);
          if (other !== undefined && other.id !== next.id) {
            return `${catalog}: the API "${next.api.name}" is already served by ${other.name} (${other.id}).`;
          }
        }
        for (const name of next.uses) {
          // Every API (`*`) is not a dependency: it needs nothing to be there.
          if (name === everyApi) continue;
          const server = apps.serving(name);
          const served =
            next.api?.name === name ||
            (server !== undefined && server.id !== next.id);
          if (!served) {
            return `${manifest}: it uses "${name}", which no installed app serves.`;
          }
        }
        const current = apps.byId(next.id);
        const old = current?.api;
        if (old === undefined) return undefined;
        const users = apps.all.filter(
          (app) => app.id !== next.id && app.uses.includes(old.name),
        );
        if (users.length === 0) return undefined;
        const who = `${users.map((app) => app.name).join(", ")} ${users.length === 1 ? "uses" : "use"} it`;
        if (next.api?.name !== old.name) {
          return `${catalog}: this version does not serve "${old.name}", and ${who}.`;
        }
        const api = next.api;
        for (const [name, operation] of Object.entries(old.operations)) {
          if (operation.visibility !== "public") continue;
          const now = Object.hasOwn(api.operations, name)
            ? api.operations[name]
            : undefined;
          if (now?.visibility !== "public") {
            return `${catalog}: the public operation "${name}" of "${old.name}" is gone, and ${who}.`;
          }
        }
        for (const [name, topic] of Object.entries(old.topics)) {
          if (topic.visibility !== "public") continue;
          const now = Object.hasOwn(api.topics, name)
            ? api.topics[name]
            : undefined;
          if (now?.visibility !== "public") {
            return `${catalog}: the public topic "${name}" of "${old.name}" is gone, and ${who}.`;
          }
        }
        return undefined;
      };

      /**
       * Makes version `n` (read as `folder`) live, by "Going live": the record and the live set
       * change the moment its backend answers. Answers why not, when it did not.
       */
      const goLive = (folder: AppFolder, n: number, by: string | null) =>
        Effect.promise(() => {
          const app: App = { ...folder, version: n };
          ensureApp(app.id, by);
          return backends.goLive(app, () => {
            setLive(app.id, n, by);
            keepName(app.id, app.name);
            problems.delete(app.id);
            apps.put(app);
          });
        });

      /** The sentence for a version that did not go live, with what it printed. */
      const notLiveSentence = (
        folder: AppFolder,
        n: number,
        reason: string,
        output: string,
      ) => {
        const now = apps.byId(folder.id);
        const back =
          now === undefined
            ? `${folder.name} is not installed.`
            : `Version ${now.version} is live again.`;
        return (
          `${folder.name} version ${n} did not go live: ${reason} ${back}` +
          (output.trim() === ""
            ? " It printed nothing."
            : ` It printed:\n${output}`)
        );
      };

      /** Removes these apps: out of the router and the rail, backends stopped, files deleted. */
      const removeAll = (ids: ReadonlyArray<string>, by: string | null) =>
        Effect.promise(async () => {
          // The record first: the rail's list changes with `drop`, and a page that reads the
          // list of apps then must find them removed.
          for (const id of ids) setLive(id, null, by);
          for (const id of ids) apps.drop(id);
          await Promise.all(ids.map((id) => backends.stop(id)));
          for (const id of ids) {
            problems.delete(id);
            db.run(
              "update versions set state = 'gone' where app = ? and source != 'bb-box' and state = 'ready'",
              id,
            );
            // The app's own data (`<data>/apps/<id>`) is kept: installing it again finds it. A
            // version being built is left to its build, which goes on.
            removeVersionsBut(id, "building");
          }
        });

      /**
       * Deletes the folders of an app's versions, but those in `state` (a build under way goes on
       * in its own), and the app's folder of versions with them when none is left.
       */
      const removeVersionsBut = (id: string, state: VersionRow["state"]) => {
        const at = join(versionsDir, id);
        if (!existsSync(at)) return;
        const kept = readdirSync(at).filter(
          (n) => /^\d+$/.test(n) && versionRow(id, Number(n))?.state === state,
        );
        if (kept.length === 0) {
          rmSync(at, { recursive: true, force: true });
          return;
        }
        for (const n of readdirSync(at))
          if (!kept.includes(n))
            rmSync(join(at, n), { recursive: true, force: true });
      };

      /** Keeps the live version and the four newest others the owner installed; deletes the rest. */
      const prune = (id: string) => {
        const live = appRow(id)?.live ?? null;
        const ready = db
          .all<{ n: number }>(
            "select n from versions where app = ? and source != 'bb-box' and state = 'ready' order by n desc",
            id,
          )
          .filter((row) => row.n !== live);
        for (const { n } of ready.slice(keptVersions)) {
          db.run(
            "update versions set state = 'gone' where app = ? and n = ?",
            id,
            n,
          );
          rmSync(versionDir(id, n), { recursive: true, force: true });
        }
      };

      const ownerOnly = (by: Asker) =>
        by.role === "owner"
          ? Effect.void
          : Effect.fail(forbidden("Only the owner installs and removes apps."));

      // ---- At start (docs/installing-apps.md, "At start") ---------------------------------

      yield* Effect.gen(function* () {
        // A table from before pushes were taken has no column for the commit.
        if (
          !db
            .all<{ name: string }>("pragma table_info(versions)")
            .some((column) => column.name === "git_commit")
        )
          db.exec("alter table versions add column git_commit text");
        // ...nor for what a build printed.
        if (
          !db
            .all<{ name: string }>("pragma table_info(versions)")
            .some((column) => column.name === "build_output")
        )
          db.exec(
            "alter table versions add column build_output text not null default ''",
          );
        privateDir(versionsDir);
        const { apps: found, refused } = loadApps(settings.appsDir);
        for (const sentence of refused)
          yield* Effect.logWarning(`refused ${sentence}`);
        const live = new Map<string, App>();
        /** Apps of the apps folder the platform has never seen. */
        const fresh: AppFolder[] = [];
        for (const folder of found) {
          bundled.set(folder.id, folder);
          const row = appRow(folder.id);
          const own = db.get<VersionRow>(
            "select * from versions where app = ? and source = 'bb-box'",
            folder.id,
          );
          if (row === undefined) fresh.push(folder);
          else if (own === undefined) {
            // An app the owner installed that now also comes with bb box: its version is listed,
            // and the owner's stays live.
            db.run(
              "insert into versions (app, n, source, installed_by, installed_at, digest, state) values (?, ?, 'bb-box', null, ?, null, 'ready')",
              folder.id,
              nextNumber(folder.id),
              Date.now(),
            );
          } else if (own.state !== "ready") {
            db.run(
              "update versions set state = 'ready' where app = ? and n = ?",
              folder.id,
              own.n,
            );
          }
        }
        // Each live version, read: the record says which, the folders say what.
        for (const row of db.all<AppRow>(
          "select id, live from apps where live is not null order by id",
        )) {
          const version = versionRow(row.id, row.live!);
          if (version === undefined) continue;
          const read = folderOf(row.id, version);
          if (typeof read === "string") {
            problems.set(row.id, read);
            continue;
          }
          const clash = [...live.values()].find(
            (other) =>
              read.folder.api !== undefined &&
              other.api?.name === read.folder.api.name,
          );
          if (clash !== undefined) {
            problems.set(
              row.id,
              `${clash.id} already serves the API "${read.folder.api!.name}".`,
            );
            continue;
          }
          live.set(row.id, { ...read.folder, version: row.live! });
        }
        // Never seen: installed, one version that came with bb box, live; unless an app the
        // owner installed already serves its API. The workspace's other checks are not made
        // here: the apps folder is taken as it is, as before there were installs.
        for (const folder of fresh) {
          const clash = [...live.values()].find(
            (other) =>
              folder.api !== undefined && other.api?.name === folder.api.name,
          );
          if (clash !== undefined) {
            yield* Effect.logWarning(
              `refused ${relative(bundledFrom, folder.apiFile!)}: ${clash.id} already serves the API "${folder.api!.name}".`,
            );
            bundled.delete(folder.id);
            continue;
          }
          ensureApp(folder.id, null);
          db.run(
            "insert into versions (app, n, source, installed_by, installed_at, digest, state) values (?, 1, 'bb-box', null, ?, null, 'ready')",
            folder.id,
            Date.now(),
          );
          setLive(folder.id, 1, null);
          keepName(folder.id, folder.name);
          live.set(folder.id, { ...folder, version: 1 });
        }
        for (const [id, sentence] of problems)
          yield* Effect.logWarning(`${id} is not running: ${sentence}`);
        for (const app of live.values()) apps.put(app);
        // A folder of the apps folder that is gone: its version is gone, and if it was live the
        // app is removed, with its dependents. Not decided while a folder there cannot be read:
        // it may be the one.
        if (refused.length === 0) {
          const gone = db
            .all<VersionRow>(
              "select * from versions where source = 'bb-box' and state != 'gone'",
            )
            .filter((row) => !bundled.has(row.app));
          const removed = new Set<string>();
          for (const row of gone) {
            db.run(
              "update versions set state = 'gone' where app = ? and n = ?",
              row.app,
              row.n,
            );
            if (appRow(row.app)?.live === row.n) {
              removed.add(row.app);
              for (const other of dependentsOf(row.app)) removed.add(other);
            }
          }
          if (removed.size > 0) {
            yield* Effect.logWarning(
              `removed ${[...removed].join(", ")}: the apps folder no longer has ${[...removed].filter((id) => gone.some((row) => row.app === id)).join(", ")}.`,
            );
            for (const id of removed) {
              apps.drop(id);
              setLive(id, null, null);
              problems.delete(id);
              db.run(
                "update versions set state = 'gone' where app = ? and source != 'bb-box' and state = 'ready'",
                id,
              );
              rmSync(join(versionsDir, id), { recursive: true, force: true });
            }
          }
        }
        // A build the platform stopped in (or died in) is over: the version is refused.
        db.run(
          "update versions set state = 'refused', output = ? where state = 'building'",
          "bb box stopped while it was being built.",
        );
        // What an install cut short left: a folder being unpacked or built, or a version not
        // recorded.
        for (const id of readdirSync(versionsDir)) {
          const at = join(versionsDir, id);
          if (id.startsWith(".")) {
            rmSync(at, { recursive: true, force: true });
            continue;
          }
          for (const n of existsSync(at) ? readdirSync(at) : []) {
            const row = /^\d+$/.test(n) ? versionRow(id, Number(n)) : undefined;
            if (
              row === undefined ||
              row.source === "bb-box" ||
              row.state !== "ready"
            )
              rmSync(join(at, n), { recursive: true, force: true });
          }
        }
        for (const app of apps.all) backends.start(app);
      });

      // ---- The operations ----------------------------------------------------------------

      const install = (
        archive: AsyncIterable<Uint8Array>,
        by: Asker,
        pushed?: Pushed,
        heard: Heard = () => undefined,
      ) =>
        Effect.gen(function* () {
          yield* ownerOnly(by);
          const staging = join(
            versionsDir,
            `.incoming-${randomBytes(6).toString("hex")}`,
          );
          const discard = () =>
            rmSync(staging, { recursive: true, force: true });
          // Unpacked as it arrives, before the lock: an upload waiting its turn would stop
          // arriving. Whatever goes wrong, nothing of it is left.
          const unpacked = yield* Effect.tryPromise({
            // Removed here, once the unpacking has stopped writing: also when the request is
            // gone and this is called off.
            try: (signal) =>
              unpack(archive, staging, signal).catch((error: unknown) => {
                discard();
                throw error;
              }),
            catch: (error) => {
              return error instanceof UnpackRefused
                ? invalidInput(error.message)
                : new Refused({
                    status: 500,
                    name: "Failed",
                    message: `The archive could not be unpacked: ${(error as Error).message}`,
                  });
            },
          }).pipe(Effect.map(({ folder }) => folder));
          // The manifest, before the build: what the build may make is looked at after it.
          const head = readManifest(unpacked, unpacked);
          if (typeof head !== "object") {
            discard();
            return yield* invalidInput(
              head ??
                (pushed === undefined
                  ? "The archive has no app.json at its top."
                  : `Commit ${pushed.commit.slice(0, 7)} has no app.json at the top of the repository.`),
            );
          }
          if (pushed !== undefined && head.id !== pushed.repository) {
            discard();
            return yield* invalidInput(
              `app.json: its id is "${head.id}", and this is the repository of "${pushed.repository}". Push it to the repository named for its id, or change the id.`,
            );
          }
          // A digest of what was sent, before any build: the same files are the same version.
          const digest = folderDigest(unpacked);
          // Waiting for its turn, or building, it can be called off (whoever asked has gone);
          // once it goes live, never: never half a change.
          return yield* appTurn(
            head,
            heard,
            head.build.length === 0
              ? Effect.gen(function* () {
                  const loaded = loadApp(unpacked, unpacked);
                  if (typeof loaded !== "object") {
                    discard();
                    return yield* invalidInput(
                      loaded ?? "The archive has no app.json at its top.",
                    );
                  }
                  const missing = dependenciesMissing(loaded, unpacked);
                  if (missing !== undefined) {
                    discard();
                    return yield* invalidInput(missing);
                  }
                  return yield* lock.withPermit(
                    Effect.uninterruptible(
                      installUnpacked(
                        loaded,
                        unpacked,
                        digest,
                        discard,
                        by,
                        pushed,
                      ),
                    ),
                  );
                })
              : installBuilt(
                  head,
                  unpacked,
                  digest,
                  discard,
                  by,
                  pushed,
                  heard,
                ),
          ).pipe(Effect.onInterrupt(() => Effect.sync(discard)));
        });

      /**
       * Runs `effect` in the app's turn: one install of an app at a time, from its build to its
       * going live. One that has to wait is told so.
       */
      const appTurn = <A, E>(
        head: ManifestHead,
        heard: Heard,
        effect: Effect.Effect<A, E>,
      ) =>
        Effect.suspend(() => {
          let turn = turns.get(head.id);
          if (turn === undefined) {
            turn = Semaphore.makeUnsafe(1);
            turns.set(head.id, turn);
          }
          const before = inTurn.get(head.id) ?? 0;
          if (before > 0)
            heard(
              `Another install of ${head.name} is under way: this one waits its turn.`,
            );
          inTurn.set(head.id, before + 1);
          return turn.withPermit(effect).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                const left = (inTurn.get(head.id) ?? 1) - 1;
                if (left === 0) inTurn.delete(head.id);
                else inTurn.set(head.id, left);
              }),
            ),
          );
        });

      /** Records version `n` as refused, with why, and deletes its files. */
      const refuseVersion = (id: string, n: number, sentence: string) => {
        // Its files first: a version recorded refused has none left.
        rmSync(versionDir(id, n), { recursive: true, force: true });
        db.run(
          "update versions set state = 'refused', output = ? where app = ? and n = ?",
          sentence,
          id,
          n,
        );
      };

      /** "Version 3 is still live.", or that the app is not installed. */
      const stillLive = (id: string, name: string) => {
        const now = apps.byId(id);
        return now === undefined
          ? `${name} is not installed.`
          : `Version ${now.version} is still live.`;
      };

      /**
       * An install whose manifest has `build`, in its app's turn: a new version made in its own
       * folder, built there (builds.ts), then checked and made live under the lock. The version
       * is recorded as it begins (`building`), so its number is taken; whatever stops it on the
       * way (its build failing or being stopped, a check, its backend not starting) records it
       * refused with why, and deletes its files.
       */
      const installBuilt = (
        head: ManifestHead,
        unpacked: string,
        digest: string,
        discard: () => void,
        by: Asker,
        pushed: Pushed | undefined,
        heard: Heard,
      ) =>
        Effect.gen(function* () {
          const current = apps.byId(head.id);
          if (
            current !== undefined &&
            versionRow(current.id, current.version)?.digest === digest
          ) {
            discard();
            return {
              app: current.id,
              version: current.version,
              message: `${current.name} version ${current.version} is already live with these files.`,
            };
          }
          if (stopping) {
            discard();
            return yield* new Refused({
              status: 503,
              name: "Unavailable",
              message: "The platform is stopping.",
            });
          }
          // Built where it will run, never moved after: what a build writes may name its folder.
          const n = nextNumber(head.id);
          const dir = versionDir(head.id, n);
          privateDir(join(versionsDir, head.id));
          renameSync(unpacked, dir);
          discard();
          ensureApp(head.id, by.id);
          db.run(
            "insert into versions (app, n, source, git_commit, installed_by, installed_at, digest, state) values (?, ?, ?, ?, ?, ?, ?, 'building')",
            head.id,
            n,
            pushed?.source ?? "upload",
            pushed?.commit ?? null,
            by.id,
            Date.now(),
            digest,
          );
          const tell = (line: string) => {
            process.stdout.write(`[${head.id} build] ${line}\n`);
            heard(line);
          };
          tell(`Building ${head.name} version ${n}.`);
          let builtYet = false;
          return yield* Effect.gen(function* () {
            const built = yield* Effect.callback<Built>((resume) => {
              const build = startBuild({
                dir,
                commands: head.build,
                dataDir: settings.dataDir,
                ms: settings.buildMs,
                heard: tell,
              });
              builds.add(build);
              void build.done.then((result) => {
                builds.delete(build);
                resume(Effect.succeed(result));
              });
              // Called off (whoever asked has gone): every process of it ends before this does.
              return Effect.promise(() => build.stop("Called off."));
            });
            builtYet = true;
            db.run(
              "update versions set build_output = ? where app = ? and n = ?",
              built.output,
              head.id,
              n,
            );
            if (built.failed !== undefined) {
              const sentence = `${head.name} version ${n} was not built: ${built.failed} ${stillLive(head.id, head.name)}`;
              // Recorded without what it printed: the version keeps all of that (`build`).
              refuseVersion(head.id, n, sentence);
              return yield* new Refused({
                status: 422,
                name: "BuildFailed",
                message:
                  sentence +
                  (built.tail.trim() === ""
                    ? " It printed nothing."
                    : ` It printed:\n${built.tail}`),
              });
            }
            tell(`${head.name} version ${n} is built.`);
            // What the build made, checked as any version's files are.
            const loaded = loadApp(dir, dir);
            const problem =
              typeof loaded === "object"
                ? dependenciesMissing(loaded, dir)
                : (loaded ?? "app.json is gone after the build.");
            if (problem !== undefined || typeof loaded !== "object") {
              refuseVersion(head.id, n, problem!);
              return yield* invalidInput(problem!);
            }
            // Going live, in the workspace's turn: never called off once begun.
            return yield* lock.withPermit(
              Effect.uninterruptible(
                Effect.gen(function* () {
                  // Against the workspace as it is now, after the build.
                  const problem = workspaceProblem(loaded, (file) =>
                    relative(dir, file),
                  );
                  if (problem !== undefined) {
                    refuseVersion(head.id, n, problem);
                    return yield* invalidInput(problem);
                  }
                  db.run(
                    "update versions set state = 'ready' where app = ? and n = ?",
                    head.id,
                    n,
                  );
                  return yield* goLiveNew(loaded, n, by);
                }),
              ),
            );
          }).pipe(
            // Whoever asked went away while it was built or waited to go live: nothing of it
            // is left but its record.
            Effect.onInterrupt(() =>
              Effect.sync(() =>
                refuseVersion(
                  head.id,
                  n,
                  `${head.name} version ${n} ${builtYet ? "did not go live" : "was not built"}: whoever sent it went away first.`,
                ),
              ),
            ),
          );
        });

      /** The rest of an install, under the lock: the checks, the version, going live. */
      const installUnpacked = (
        loaded: AppFolder,
        unpacked: string,
        digest: string,
        discard: () => void,
        by: Asker,
        pushed: Pushed | undefined,
      ) =>
        Effect.gen(function* () {
          const current = apps.byId(loaded.id);
          const currentRow =
            current === undefined
              ? undefined
              : versionRow(current.id, current.version);
          if (current !== undefined && currentRow?.digest === digest) {
            discard();
            return {
              app: current.id,
              version: current.version,
              message: `${current.name} version ${current.version} is already live with these files.`,
            };
          }
          const problem = workspaceProblem(loaded, (file) =>
            relative(unpacked, file),
          );
          if (problem !== undefined) {
            discard();
            return yield* invalidInput(problem);
          }
          const n = nextNumber(loaded.id);
          const dir = versionDir(loaded.id, n);
          privateDir(join(versionsDir, loaded.id));
          renameSync(unpacked, dir);
          discard();
          ensureApp(loaded.id, by.id);
          db.run(
            "insert into versions (app, n, source, git_commit, installed_by, installed_at, digest, state) values (?, ?, ?, ?, ?, ?, ?, 'ready')",
            loaded.id,
            n,
            pushed?.source ?? "upload",
            pushed?.commit ?? null,
            by.id,
            Date.now(),
            digest,
          );
          // Read again where it now lives: every path in it is the folder's.
          return yield* goLiveNew(loadApp(dir, dir) as AppFolder, n, by);
        });

      /**
       * A new version, ready in its folder, made live: refused (recorded so, its files deleted)
       * if its backend does not answer; the versions beyond those kept are then deleted.
       */
      const goLiveNew = (folder: AppFolder, n: number, by: Asker) =>
        Effect.gen(function* () {
          const notLive = yield* goLive(folder, n, by.id);
          if (notLive !== undefined) {
            const sentence = notLiveSentence(
              folder,
              n,
              notLive.reason,
              notLive.output,
            );
            refuseVersion(folder.id, n, sentence);
            return yield* new Refused({
              status: 422,
              name: "NotLive",
              message: sentence,
            });
          }
          prune(folder.id);
          return {
            app: folder.id,
            version: n,
            message: `${folder.name} version ${n} is live.`,
          };
        });

      const makeLive = (id: string, n: number, by: Asker) =>
        Effect.gen(function* () {
          yield* ownerOnly(by);
          const row = versionRow(id, n);
          if (row === undefined) {
            return yield* notFound(`${id} has no version ${n}.`);
          }
          if (row.state !== "ready") {
            return yield* invalidInput(
              `Version ${n} of ${id} is ${row.state === "gone" ? "gone: its files are deleted" : row.state === "building" ? "being built: it goes live once it is built" : "refused: it was not built, or did not go live"}.`,
            );
          }
          const current = apps.byId(id);
          if (current?.version === n) {
            return {
              app: id,
              version: n,
              message: `${current.name} version ${n} is already live.`,
            };
          }
          const read = folderOf(id, row);
          if (typeof read === "string") return yield* invalidInput(read);
          const problem = workspaceProblem(read.folder, read.shown);
          if (problem !== undefined) return yield* invalidInput(problem);
          const notLive = yield* goLive(read.folder, n, by.id);
          if (notLive !== undefined) {
            return yield* new Refused({
              status: 422,
              name: "NotLive",
              message: notLiveSentence(
                read.folder,
                n,
                notLive.reason,
                notLive.output,
              ),
            });
          }
          return {
            app: id,
            version: n,
            message: `${read.folder.name} version ${n} is live.`,
          };
        });

      const remove = (id: string, along: ReadonlyArray<string>, by: Asker) =>
        Effect.gen(function* () {
          yield* ownerOnly(by);
          if (id === boxAppId)
            return yield* notFound("bb box itself cannot be removed.");
          const running = apps.byId(id);
          if (running === undefined && (appRow(id)?.live ?? null) === null) {
            return yield* notFound(`There is no app ${id} installed here.`);
          }
          const app = { name: nameOf(id) };
          const others = dependentsOf(id);
          const named = [...new Set(along)].sort();
          if (
            named.length !== others.length ||
            named.some((other, i) => other !== others[i])
          ) {
            return yield* new Refused({
              status: 409,
              name: "Conflict",
              message:
                others.length === 0
                  ? `Removing ${app.name} removes no other app: name none.`
                  : `Removing ${app.name} also removes ${others.join(", ")}: name exactly those.`,
              details: { removes: others },
            });
          }
          yield* removeAll([id, ...others], by.id);
          return {
            app: id,
            version: null,
            removed: [id, ...others],
            message:
              others.length === 0
                ? `${app.name} is removed. Its data is kept.`
                : `${app.name} is removed, and with it ${others.join(", ")}. Their data is kept.`,
          };
        });

      const installAgain = (id: string, by: Asker) =>
        Effect.gen(function* () {
          yield* ownerOnly(by);
          const row = db.get<VersionRow>(
            "select * from versions where app = ? and source = 'bb-box'",
            id,
          );
          if (row === undefined || row.state !== "ready") {
            return yield* notFound(
              `${id} does not come with this bb box, and has no repository here with a main.`,
            );
          }
          return yield* makeLive(id, row.n, by);
        });

      /**
       * Install again: the version that came with bb box, or else the tip of `main` of the app's
       * repository, installed as a push of it would be (unpacked before the lock, as any install).
       */
      const installAgainOrTip = (id: string, by: Asker) =>
        Effect.gen(function* () {
          yield* ownerOnly(by);
          const bundledRow = db.get<VersionRow>(
            "select * from versions where app = ? and source = 'bb-box' and state = 'ready'",
            id,
          );
          const tip =
            bundledRow === undefined && appIdPattern.test(id)
              ? mainTip(settings.dataDir, id)
              : undefined;
          if (tip === undefined)
            return yield* lock.withPermit(
              Effect.uninterruptible(installAgain(id, by)),
            );
          return yield* install(
            commitArchive(settings.dataDir, repoDir(settings.dataDir, id), tip),
            by,
            { source: "git", commit: tip, repository: id },
          );
        });

      const deleteData = (id: string, by: Asker) =>
        Effect.gen(function* () {
          yield* ownerOnly(by);
          const name = nameOf(id);
          if (
            apps.byId(id) !== undefined ||
            (appRow(id)?.live ?? null) !== null
          ) {
            return yield* new Refused({
              status: 409,
              name: "Conflict",
              message: `${name} is installed: remove it first, then delete its data.`,
            });
          }
          // An id as app.json has it, so the folder is always one inside `<data>/apps`.
          const dir = dataDirOf(id);
          const repo = repoDir(settings.dataDir, id);
          const kept = appIdPattern.test(id) && existsSync(dir);
          const pushed = appIdPattern.test(id) && existsSync(repo);
          if (!kept && !pushed) {
            return yield* notFound(`There is no data of ${name} kept here.`);
          }
          rmSync(dir, { recursive: true, force: true });
          // Its repository goes with it: what was pushed is the app's too.
          deleteRepo(settings.dataDir, id);
          return {
            app: id,
            version: null,
            message: pushed
              ? `The data of ${name} and its repository are deleted.`
              : `The data of ${name} is deleted.`,
          };
        });

      const list = (): AppView[] =>
        db
          .all<{ id: string; live: number | null }>(
            "select id, live from apps order by id",
          )
          .flatMap((row) => {
            const versions = versionRows(row.id);
            const app = apps.byId(row.id);
            const dataKept = existsSync(dataDirOf(row.id));
            const repository =
              existsSync(repoDir(settings.dataDir, row.id)) &&
              mainTip(settings.dataDir, row.id) !== undefined;
            // A removed app is listed while there is a version to make live, its data, or its
            // repository.
            if (
              row.live === null &&
              !dataKept &&
              !repository &&
              !versions.some((version) => version.state === "ready")
            )
              return [];
            const problem = problems.get(row.id);
            return [
              {
                id: row.id,
                name: nameOf(row.id),
                live: row.live,
                ...(problem === undefined ? {} : { problem }),
                comesWithBbBox: versions.some(
                  (version) =>
                    version.source === "bb-box" && version.state === "ready",
                ),
                usesEveryApi: app?.uses.includes("*") ?? false,
                dependents: app === undefined ? [] : dependentsOf(row.id),
                versions: versions.map((version) => ({
                  n: version.n,
                  source: version.source,
                  ...(version.git_commit === null
                    ? {}
                    : { commit: version.git_commit }),
                  installedBy: version.installed_by,
                  installedAt: version.installed_at,
                  state: version.state,
                  ...(version.output === "" ? {} : { output: version.output }),
                  ...(version.build_output === ""
                    ? {}
                    : { build: version.build_output }),
                })),
                dataKept,
                repository,
              },
            ];
          });

      return Installs.of({
        list,
        dependents: dependentsOf,
        install: (archive, by, pushed, heard) =>
          install(archive, by, pushed, heard),
        makeLive: (id, n, by) =>
          lock.withPermit(Effect.uninterruptible(makeLive(id, n, by))),
        remove: (id, along, by) =>
          lock.withPermit(Effect.uninterruptible(remove(id, along, by))),
        installAgain: installAgainOrTip,
        deleteData: (id, by) =>
          lock.withPermit(Effect.uninterruptible(deleteData(id, by))),
      });
    }),
  );
}
