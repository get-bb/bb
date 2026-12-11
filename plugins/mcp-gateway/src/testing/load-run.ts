import { FULL_LOAD, runLoad } from "./load.js";
import type { LoadOptions } from "./load.js";

const numbers: (keyof LoadOptions)[] = [
  "connections",
  "toolsPerConnection",
  "threads",
  "stormMs",
  "legacySessions",
  "upstreamCallers",
  "subscribers",
  "updates",
  "listChanges",
  "churnMs",
  "sessionIdleMs",
  "seed",
];

const options: LoadOptions = { ...FULL_LOAD, log: (line) => console.log(line) };
for (const argument of process.argv.slice(2)) {
  const [key, value] = argument.replace(/^--/u, "").split("=");
  if (
    key !== undefined &&
    value !== undefined &&
    (numbers as string[]).includes(key)
  ) {
    Object.assign(options, { [key]: Number(value) });
  }
}
const started = Date.now();
const report = await runLoad(options);
console.log(JSON.stringify(report, null, 2));
console.log(`took ${Math.round((Date.now() - started) / 1_000)} s`);
if (report.failures.length > 0) {
  console.log("FAILED:\n- " + report.failures.join("\n- "));
  process.exit(1);
}
console.log("PASSED");
