// Not in the package. Use the same server entry point; inject only these four deadlines.
import { boot } from "../../src/boot.ts";
import { readSettings } from "../../src/settings.ts";
await boot({
  ...readSettings(process.argv.slice(2), process.env),
  bodyMs: 3000,
  publishIdleMs: 3000,
  openAnswerMs: 6000,
  goLiveMs: 10_000,
});
