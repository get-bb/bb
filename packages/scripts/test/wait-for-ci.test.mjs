import { expect, it } from "vitest";
import { waitForCi } from "../../../scripts/lib/wait-for-ci.mjs";

const run = (id, status, conclusion = null, event = "push") => ({
  id,
  status,
  conclusion,
  event,
  html_url: `https://example.test/runs/${id}`,
});

function wait(responses) {
  let time = 0;
  let calls = 0;
  const result = waitForCi({
    api: async () => {
      const response = responses[Math.min(calls++, responses.length - 1)];
      if (response instanceof Error) throw response;
      return { workflow_runs: response };
    },
    sha: "abc",
    log: () => {},
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
  });
  return { result, elapsed: () => time };
}

it("waits for a run that has not appeared or finished yet", async () => {
  const { result } = wait([
    [],
    [run(1, "queued")],
    [run(1, "in_progress")],
    [run(1, "completed", "success")],
  ]);
  await expect(result).resolves.toBe("passed");
});

it.each(["failure", "cancelled", "timed_out"])(
  "stops the release when CI ends with %s",
  async (conclusion) => {
    const { result } = wait([[run(1, "completed", conclusion)]]);
    await expect(result).rejects.toThrow(conclusion);
  },
);

it("does not accept a pull request run for the same commit", async () => {
  const { result, elapsed } = wait([
    [run(1, "completed", "success", "pull_request")],
  ]);
  await expect(result).resolves.toBe("missing");
  expect(elapsed()).toBe(3 * 60_000);
});

it("uses the newest run", async () => {
  const { result } = wait([
    [run(1, "completed", "failure"), run(2, "completed", "success")],
  ]);
  await expect(result).resolves.toBe("passed");
});

it("gives up on a run that never finishes", async () => {
  const { result } = wait([[run(1, "in_progress")]]);
  await expect(result).rejects.toThrow("within 40 minutes");
});

it("survives a short API outage but not a lasting one", async () => {
  const outage = new Error("HTTP 502");
  await expect(
    wait([outage, outage, [run(1, "completed", "success")]]).result,
  ).resolves.toBe("passed");
  await expect(wait([outage]).result).rejects.toThrow("HTTP 502");
});
