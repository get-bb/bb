import { readFileSync } from "node:fs";
import { describeServices as manifest } from "@get-bb/plugin";
import * as tasks from "../tasks/api.js";
import { expect, it } from "vitest";
import * as awake from "../keep-awake/api.js";
import * as limits from "../concurrency/api.js";
import { RetryDecisions } from "../retry/api.js";
import retry from "../retry/server.js";
import worker from "../retry/worker.js";
import { appServices } from "../retry/runs.js";

const pilots = [
  ["Concurrency Limit", "server", manifest(limits.serverServices)],
  ["Concurrency Limit", "host", manifest(limits.hostServices)],
  ["Concurrency Limit", "app", manifest(limits.appServices)],
  ["Keep Awake", "server", manifest(awake.serverServices)],
  ["Keep Awake", "host", manifest(awake.hostServices)],
  ["Keep Awake", "app", manifest(awake.appServices)],
  ["Tasks", "server", manifest(tasks.serverServices)],
  ["Tasks", "app", manifest(tasks.appServices)],
  ["Provider Retry", "server", retry.services],
  ["Workflows", "server", worker.services],
  ["Workflows", "app", manifest(appServices)],
] as const;

it("keeps the R9 dependency matrix aligned with the private pilot declarations", () => {
  const doc = readFileSync(
    new URL(
      "../../../docs/plugin-sdk-framework/pilot-matrix.md",
      import.meta.url,
    ),
    "utf8",
  );
  const table = doc
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .slice(2)
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
  const ids = (names: string[]) => names.sort().join(", ") || "—";
  expect(table).toEqual(
    pilots.map(([name, runtime, entry]) => [
      name,
      runtime,
      ids(entry.inject.map((r) => r.contract.id)),
      ids(entry.optional.map((r) => r.contract.id)),
      ids(entry.provides.map((r) => r.id)),
    ]),
  );
  const offered = retry.services.provides.find(
    (contract) => contract.id === "provider-retry/decisions",
  );
  expect(offered).toBeDefined();
  const expected = manifest({ optional: [RetryDecisions] }).optional;
  expect(worker.services.optional).toEqual(expected);
  expect(offered).toEqual(expected[0]?.contract);
});
