/**
 * The package's command, after bin.cjs has checked the Node version: `--help`, `--version`, the
 * claim on the data folder, then the platform itself (platform/src/main.js, which reads the same
 * arguments and refuses a taken port).
 *
 * The name and the version come from package/package.json, at build time.
 */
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
  BB_BOX_DATA        where the data is kept (default ~/.bb-box)
  BB_BOX_URL         the address people open, if not http://127.0.0.1:<port>
  BB_BOX_HOSTS       more host names to answer to, comma-separated
  BB_BOX_APPS        a folder of apps to come installed in place of Do Code and Machines;
                     each is installed the first time it is seen, and the owner can replace or
                     remove it like any other app
  BB_BOX_TRUST_PROXY 1 when a proxy on this machine is in front and puts the caller's address
                     last in X-Forwarded-For (tailscale serve does)
  BB_BOX_OPEN_PER_ADDRESS  how many open-route requests and WebSockets one address may hold
                     open at once, 1 to 256 (default 50)
  BB_BOX_GITHUB_CLIENT_ID, BB_BOX_GITHUB_CLIENT_SECRET  a GitHub OAuth app's, both or neither:
                     people may also sign in with GitHub; its callback address is
                     <BB_BOX_URL>/shell/auth/callback/github
  BB_BOX_MCP_ACCESS_SECONDS  how long the access token an MCP client signs in for lives
                     (default 3600); MCP clients sign in at <BB_BOX_URL>/mcp
  BB_MACHINES_SERVER_COMPUTER  0 so that this computer is not one of the machines: no
                     thread runs commands here, and each person pairs a computer of their own
                     in Machines (default 1: the owner's threads run commands here)
  OPENROUTER_API_KEY  Do Code's models through OpenRouter; without it, or a model signed in to
                      in Do Code's settings, an echo model answers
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
const holder = await claimDataDir(
  settings.dataDir,
  settings.host,
  settings.port,
).catch((error: Error) => refuse(error.message));
if (holder !== undefined) refuse(inUse(settings.dataDir, holder));

// A variable, so that the build leaves the platform as a file of its own.
const platform = new URL("./platform/src/main.js", import.meta.url).href;
await import(platform);
