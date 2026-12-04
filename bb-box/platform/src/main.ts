/**
 * Starts the platform: `node src/main.ts [--port <n>]`. Settings are in settings.ts.
 * SIGINT or SIGTERM stops it cleanly, backends included, each given the time its app asked for
 * (`backend.stopSeconds`); a second one stops them at once.
 *
 * A bad setting, a data folder another platform is using, or a port that is taken is one sentence
 * and exit code 1, before anything starts.
 */
import { boot } from "./boot.ts";
import { readSettings, type SettingsShape } from "./settings.ts";
let settings: SettingsShape;
try {
  settings = readSettings(process.argv.slice(2), process.env);
} catch (error) {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exit(1);
}
await boot(settings);
