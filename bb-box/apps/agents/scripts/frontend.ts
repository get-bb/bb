// Copies Agents' web app, as its own build made it (agents/apps/web/dist, built for
// /apps/agents/), into this app's `dist/`, the folder app.json serves as the frontend. Source
// maps stay behind: the platform serves every file of the folder to anyone signed in.
import { cpSync, existsSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const built = fileURLToPath(
  new URL("../../../agents/apps/web/dist", import.meta.url),
);
const served = fileURLToPath(new URL("../dist", import.meta.url));
if (!existsSync(`${built}/index.html`))
  throw new Error(`Build the web app first: ${built}`);
rmSync(served, { recursive: true, force: true });
cpSync(built, served, {
  recursive: true,
  filter: (path) => !path.endsWith(".map"),
});
