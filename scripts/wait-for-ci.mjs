import { appendFileSync } from "node:fs";
import { actionsApi } from "./lib/actions-cache.mjs";
import { waitForCi } from "./lib/wait-for-ci.mjs";

const sha = process.env.GITHUB_SHA;
if (!sha) throw new Error("GITHUB_SHA is required");

try {
  const result = await waitForCi({ api: actionsApi(), sha });
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `result=${result}\n`);
} catch (error) {
  console.error(`::error::${error.message}`);
  process.exitCode = 1;
}
