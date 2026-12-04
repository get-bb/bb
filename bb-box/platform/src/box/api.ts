/**
 * The platform's own API, `app.bb.box` (docs/installing-apps.md, step 2): served in the
 * platform's process by box/box.ts, found in the catalog like any app's, under the app id `box`
 * that no app may take (docs/protocol/1-manifest.md). Its descriptions are what an agent reads
 * to find how to install an app here, so they say what to send and what comes back.
 */
import { catalogOf, defineApi, mutation, query, s } from "@bb-box/app-kit/api";

/** The app id the platform's API is served under: its raw routes are `/raw/box/...`. */
export const boxAppId = "box";
export const boxApiName = "app.bb.box";

const done = s.object(
  {
    app: s.string({ description: "The app's id." }),
    version: s.oneOf(s.integer(), s.null()),
    message: s.string({
      description: "What happened, in a sentence to show the person.",
    }),
  },
  {
    description:
      "What the change did: the app, the version now live (null once removed), and a sentence.",
  },
);

const version = s.object({
  n: s.integer({ description: "The version's number, from 1, never reused." }),
  source: s.enum(["bb-box", "upload", "git"], {
    description:
      '"bb-box": it came with bb box and runs from its files. "upload": the owner installed it as a .tgz. "git": the owner pushed it to main of the app\'s repository.',
  }),
  commit: s.optional(
    s.string({
      description: "For a version that was pushed: the commit's full hash.",
    }),
  ),
  installedBy: s.oneOf(s.string(), s.null()),
  installedAt: s.integer({ description: "When, in milliseconds since 1970." }),
  state: s.enum(["ready", "building", "refused", "gone"], {
    description:
      '"ready": its files are here and it can be made live. "building": its build is under way, and it goes live once built. "refused": it was not built, or did not go live. "gone": its files are deleted.',
  }),
  output: s.optional(
    s.string({
      description:
        "For a refused version: why, with what its backend printed; for one whose build failed, why alone (build has what it printed).",
    }),
  ),
  build: s.optional(
    s.string({
      description:
        "For a version that was built (app.json's build): what its build printed, the last 64 KB of it.",
    }),
  ),
});

const app = s.object({
  id: s.string(),
  name: s.string(),
  live: s.oneOf(s.integer(), s.null()),
  problem: s.optional(
    s.string({
      description:
        "Why its live version is not running, when it could not be read at start.",
    }),
  ),
  comesWithBbBox: s.boolean({
    description:
      "Whether a version of it came with bb box, so it can be installed again once removed.",
  }),
  usesEveryApi: s.boolean({
    description:
      'Whether its live version may call every public API in the workspace ("uses": ["*"]), as the person it acts for.',
  }),
  dependents: s.array(s.string(), {
    description:
      "The apps removed with it: those that use its API, and those that use theirs.",
  }),
  versions: s.array(version, { description: "Newest first." }),
  repository: s.boolean({
    description:
      "Whether it has a git repository here with a main (/git): kept when it is removed; apps.installAgain installs its tip when no version came with bb box.",
  }),
});

export const boxApi = defineApi({
  name: boxApiName,
  description:
    "bb box itself: the apps of this workspace and their versions; installing an app, going back to a version, removing one; and the guide to writing an app, with a starter to begin from.",
  permissions: {
    read: {
      title: "See the apps and read the guide",
      grantedTo: "member",
      description: "Everyone in the workspace.",
    },
    install: {
      title: "Install and remove apps",
      grantedTo: "owner",
      description:
        "Only the owner: an app's backend runs as the platform's user, so installing one is trusting its code.",
    },
  },
  operations: {
    "apps.list": query({
      description:
        "Every app the workspace has or can install again: its live version (null once removed), its versions newest first, the apps removed with it, and whether it may call every API.",
      permission: "read",
      input: s.object({}),
      output: s.object({ apps: s.array(app) }),
    }),
    "apps.makeLive": mutation({
      description:
        "Makes a version that is here (state ready) live: going back to an older one, or forward again. Its backend must answer its health check, or the version before stays live and this is refused (NotLive) with what it printed.",
      permission: "install",
      input: s.object({
        app: s.string({ description: "The app's id." }),
        version: s.integer({
          minimum: 1,
          description: "The version's number.",
        }),
      }),
      output: done,
      errors: ["NotLive"],
    }),
    "apps.remove": mutation({
      description:
        "Removes an app and every app that depends on it: they leave the rail and stop, and their versions' files are deleted. Their data is kept, for installing them again. `with` must name exactly the apps removed with it (apps.list gives them as `dependents`), or nothing happens and the refusal (409 Conflict) names them in `error.removes`.",
      permission: "install",
      input: s.object({
        app: s.string({ description: "The app's id." }),
        with: s.array(s.string(), {
          description:
            "The ids of the apps removed with it, [] for none: exactly its dependents.",
        }),
      }),
      output: s.object({
        app: s.string(),
        version: s.null(),
        removed: s.array(s.string(), {
          description: "Every app that was removed.",
        }),
        message: s.string(),
      }),
      errors: ["Conflict"],
    }),
    "apps.installAgain": mutation({
      description:
        "Makes the version that came with bb box live again, after the app was removed or replaced. For an app that did not come with bb box and has a repository here, installs the tip of its main, as a push of it would: built anew if its app.json has a build (refused with BuildFailed, and the end of what the build printed, if the build fails).",
      permission: "install",
      input: s.object({ app: s.string({ description: "The app's id." }) }),
      output: done,
      errors: ["NotLive", "BuildFailed"],
    }),
    guide: query({
      description:
        "The guide to writing an app for this bb box and installing it, in Markdown, with this box's addresses in it. Read it before writing an app. The same text is at the raw route /guide.md.",
      permission: "read",
      input: s.object({}),
      output: s.object({ guide: s.string() }),
    }),
  },
  raw: {
    "/install": {
      description:
        'POST an app\'s folder packed as a .tgz (app.json at the top of the archive, or inside one folder) as the body, Content-Type application/gzip. It is installed as a new version and made live: a new app, or a new version of the app its app.json names. If app.json has a build, it is built here first (npm install, a bundler), which can take minutes: the answer comes once it is live. There is no limit of size; the body is read as it arrives and cut off only if nothing arrives for 30 seconds. Answers 200 { "app", "version", "message" }, or a refusal with a sentence: 400 InvalidInput (the archive, the manifest, the catalog, or a check against the workspace), 422 BuildFailed (its build failed or ran out of time; the end of what it printed follows "It printed:"), 422 NotLive (its backend did not answer; the version before is live again; what it printed follows "It printed:"), 408 TimedOut, 403 Forbidden.',
      permission: "install",
    },
    "/starter.tgz": {
      description:
        "GET the starter: a small working app (a list of notes, no build step, app-kit inside), as a .tgz to unpack, rename and change.",
      permission: "read",
    },
    "/git": {
      description:
        "Git's smart HTTP protocol: each app's repository, for git clone and git push. The short address is <box>/git/<app id>.git; this route serves the same at .../raw/box/git/<app id>.git. The token goes as Authorization: Bearer <token> (git -c http.extraHeader=...), or as the password with any user name. A push to main installs the pushed commit's files as an upload of them would, built here first if app.json has a build, and is accepted only if that version goes live: the build's lines as it runs, the box's sentence, and what the app printed when it did not start, come back as the push's remote: lines. A first push makes the repository; app.json's id must be the repository's name. Other branches and tags are kept, and nothing is installed from them. A clone gives the source back.",
      permission: "install",
    },
    "/guide.md": {
      description:
        "GET the guide to writing an app for this bb box, in Markdown: what an app is, the starter, the API, the backend, the page, and installing it here.",
      permission: "read",
    },
  },
});

/** The catalog as the platform reads it, checked at start as an app's is. */
export const boxCatalog = catalogOf(boxApi);
