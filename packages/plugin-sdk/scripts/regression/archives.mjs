import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { collectPluginAppRegistrations } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";

const version = "0.6.304";
const bytes = readFileSync(
  new URL("./archive/" + version + ".bundle", import.meta.url),
);
const fixture = await import(
  "data:text/javascript;base64," + bytes.toString("base64")
);
const trace = [];
const record = (value) => trace.push(value);
const { bb, harness } = createFakePluginHost({ pluginId: "archive" });
const worker = experimental_createHostEntryHarness(
  fixture.worker(() => record("worker stopped")),
);
try {
  await fixture.activate(bb, record);
  await harness.lifecycle.install();
  assert.deepEqual(trace, ["install"]);
  assert.equal(await harness.callRpc("echo", "server"), "server");
  const app = collectPluginAppRegistrations(fixture.app);
  assert.deepEqual(
    app.messageActions.map((action) => action.id),
    ["echo"],
  );
  assert.equal(await worker.experimental_call("echo", "worker"), "worker");
  await assert.rejects(worker.experimental_call("echo", 1));
} finally {
  await worker.experimental_dispose();
  await harness.dispose();
}
assert.deepEqual(trace.slice(-2), ["worker stopped", "dispose"]);
console.log("SDK " + version + ": server, app and worker passed");
