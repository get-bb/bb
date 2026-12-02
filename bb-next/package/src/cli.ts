/**
 * The package's command, after bin.cjs has checked the Node version: `--help`, `--version`, the
 * claim on the data folder, a check of the bundled Agents app's data when it is what will run,
 * then the platform itself (platform/src/main.js, which reads the same arguments and refuses a
 * taken port).
 *
 * The name and the version come from package/package.json, at build time.
 */
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isOtherLayout } from "../../apps/agents/src/store.ts";
import { claimDataDir, inUse } from "../../platform/src/lock.ts";
import { readSettings } from "../../platform/src/settings.ts";
import manifest from "../package.json" with { type: "json" };

const { name, version } = manifest;
const args = process.argv.slice(2);

const help = `${name} ${version}

Starts a workspace on this computer and prints a link. Open it to make the owner's account;
from there you can invite others. Ctrl-C stops it.

Usage: ${name} [--port <n>]

  --port <n>    the port, on 127.0.0.1 (or --port=<n>, or PORT; default 4500)
  --help        this text
  --version     the version

Environment:
  BB_NEXT_DATA        where the data is kept (default ~/.bb-next)
  BB_NEXT_URL         the address people open, if not http://127.0.0.1:<port>
  BB_NEXT_HOSTS       more host names to answer to, comma-separated
  ANTHROPIC_API_KEY   Agents answers with Claude; without it, with an echo model
  BB_AGENTS_MODEL     the Claude model (default claude-sonnet-5-5)
  BB_NEXT_APPS        a folder of apps to run instead of the bundled ones
`;

const refuse = (sentence: string, code = 1): never => {
  process.stderr.write(`${sentence}\n`);
  process.exit(code);
};

if (args.includes("--help") || args.includes("-h")) {
  process.stdout.write(help);
  process.exit(0);
}
if (args.includes("--version") || args.includes("-v")) {
  process.stdout.write(`${version}\n`);
  process.exit(0);
}
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--port") i++;
  else if (!args[i]!.startsWith("--port="))
    refuse(`${name} does not take "${args[i]}". See ${name} --help.`, 2);
}

const settings = (() => {
  try {
    return readSettings(args, process.env);
  } catch (error) {
    return refuse((error as Error).message, 2);
  }
})();

// One platform per data folder, claimed before anything in it is opened (the platform claims it
// again, as the same process).
const holder = await claimDataDir(settings.dataDir, settings.host, settings.port).catch(
  (error: Error) => refuse(error.message),
);
if (holder !== undefined) refuse(inUse(settings.dataDir, holder));

/** The folder's real path, or undefined if there is none. */
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};

// The bundled Agents app keeps its data here (docs/protocol/2-calls.md, BB_DATA_DIR). Its layout
// is checked only when it is what will run: BB_NEXT_APPS may hold other apps instead.
const bundledApps = fileURLToPath(new URL("./apps", import.meta.url));
const apps = process.env["BB_NEXT_APPS"] || bundledApps;
const runsBundledAgents =
  real(join(apps, "agents")) !== undefined &&
  real(join(apps, "agents")) === real(join(bundledApps, "agents"));
const agentsData = join(settings.dataDir, "apps", "agents");
const agentsFile = join(agentsData, "agents.sqlite");
const otherLayout = (() => {
  if (!runsBundledAgents) return false;
  try {
    return isOtherLayout(agentsFile);
  } catch (error) {
    // Not a database, damaged, or not writable.
    return refuse(
      `${agentsFile} cannot be used (${(error as Error).message}). Move it away to start ` +
        `Agents again with no threads (accounts and members are kept), or set BB_NEXT_DATA to ` +
        `another folder.`,
    );
  }
})();
if (otherLayout) {
  refuse(
    `The Agents data in ${agentsData} was written by another version of ${name}, which this one ` +
      `cannot read. Delete that folder to start Agents again with no threads (accounts and ` +
      `members are kept), or set BB_NEXT_DATA to another folder.`,
  );
}

// A variable, so that the build leaves the platform as a file of its own.
const platform = new URL("./platform/src/main.js", import.meta.url).href;
await import(platform);
