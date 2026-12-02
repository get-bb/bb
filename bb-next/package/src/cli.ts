/**
 * The package's command, after bin.cjs has checked the Node version: `--help`, `--version`, a
 * check of the bundled Agents app's data, then the platform itself (platform/src/main.js, which
 * reads the same arguments and refuses a taken port).
 *
 * The name and the version come from package/package.json, at build time.
 */
import { join } from "node:path";
import { isOtherLayout } from "../../apps/agents/src/store.ts";
import { readSettings } from "../../platform/src/settings.ts";
import manifest from "../package.json" with { type: "json" };

const { name, version } = manifest;
const args = process.argv.slice(2);

const help = `${name} ${version}

Starts a workspace on this computer and prints a link. Open it to make the owner's account;
from there you can invite others. Ctrl-C stops it.

Usage: ${name} [--port <n>]

  --port <n>    the port, on 127.0.0.1 (or PORT; default 4500)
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
  if (args[i] === "--port" && i + 1 < args.length) i++;
  else refuse(`${name} does not take "${args[i]}". See ${name} --help.`, 2);
}

const settings = (() => {
  try {
    return readSettings(args, process.env);
  } catch (error) {
    return refuse((error as Error).message, 2);
  }
})();

// The bundled Agents app keeps its data here (docs/protocol/2-calls.md, BB_DATA_DIR).
const agentsData = join(settings.dataDir, "apps", "agents");
if (isOtherLayout(join(agentsData, "agents.sqlite"))) {
  refuse(
    `The Agents data in ${agentsData} was written by another version of ${name}, which this one ` +
      `cannot read. Delete that folder to start Agents again with no threads (accounts and ` +
      `members are kept), or set BB_NEXT_DATA to another folder.`,
  );
}

// A variable, so that the build leaves the platform as a file of its own.
const platform = new URL("./platform/src/main.js", import.meta.url).href;
await import(platform);
