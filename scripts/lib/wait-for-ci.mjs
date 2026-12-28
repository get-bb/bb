import { setTimeout as delay } from "node:timers/promises";

const MAX_CONSECUTIVE_ERRORS = 5;
const FULL_CI_EVENTS = new Set(["push", "workflow_dispatch"]);

export async function waitForCi({
  api,
  sha,
  log = console.log,
  now = Date.now,
  sleep = delay,
  pollMs = 15_000,
  missingAfterMs = 3 * 60_000,
  timeoutMs = 40 * 60_000,
}) {
  const started = now();
  let errors = 0;
  for (;;) {
    const waited = now() - started;
    let run;
    try {
      run = await latestRun(api, sha);
      errors = 0;
    } catch (error) {
      errors += 1;
      if (errors >= MAX_CONSECUTIVE_ERRORS) throw error;
      log(`Could not read the CI status: ${error.message}. Trying again.`);
      await sleep(pollMs);
      continue;
    }

    if (run?.status === "completed") {
      if (run.conclusion !== "success") {
        throw new Error(
          `CI ended with "${run.conclusion}" for ${sha}: ${run.html_url}. Re-run its failed jobs until it passes, then re-run the failed jobs of this run.`,
        );
      }
      log(`CI passed for ${sha}: ${run.html_url}`);
      return "passed";
    }
    if (run === undefined && waited >= missingAfterMs) {
      log(`No CI run exists for ${sha}.`);
      return "missing";
    }
    if (waited >= timeoutMs) {
      throw new Error(
        `CI did not finish for ${sha} within ${Math.round(timeoutMs / 60_000)} minutes: ${run.html_url}`,
      );
    }
    log(
      run === undefined
        ? `Waiting for a CI run for ${sha} to appear.`
        : `CI is ${run.status}: ${run.html_url}`,
    );
    await sleep(pollMs);
  }
}

async function latestRun(api, sha) {
  const result = await api(
    `actions/workflows/ci.yml/runs?head_sha=${sha}&branch=main&per_page=100`,
  );
  if (!Array.isArray(result?.workflow_runs))
    throw new Error("Invalid workflow run list");
  return result.workflow_runs
    .filter(({ event }) => FULL_CI_EVENTS.has(event))
    .sort((a, b) => b.id - a.id)[0];
}
