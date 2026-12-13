import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createClientRegistry,
  collectPluginAppRegistrations,
} from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { testFactory } from "@get-bb/plugin-sdk/next";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";

async function run(version) {
  const bytes = readFileSync(
    new URL("./archive/" + version + ".bundle", import.meta.url),
  );
  const fixture = await import(
    "data:text/javascript;base64," + bytes.toString("base64")
  );
  const trace = [];
  const record = (value) => trace.push(value);
  const { bb, harness } = createFakePluginHost({
    pluginId: "archive",
    sdk: {
      plugins: {
        experimental_discoverRpc: async ({ method }) => {
          assert.equal(method, "read.v1");
          return [{ pluginId: "other", displayName: "Other", method }];
        },
        callRpc: async ({ pluginId, method, input }) => {
          assert.equal(method, "read.v1");
          return pluginId + ":" + input;
        },
      },
    },
  });
  const owner = new AbortController();
  const worker = experimental_createHostEntryHarness(
    fixture.worker(() => record("worker stopped")),
  );
  try {
    if (version === "0.6.304") {
      await fixture.activate(bb, record);
      await harness.lifecycle.install();
      assert.deepEqual(trace, ["install"]);
      assert.equal(await harness.callRpc("echo", "server"), "server");
      const app = collectPluginAppRegistrations(fixture.app);
      assert.deepEqual(
        app.messageActions.map((a) => a.id),
        ["echo"],
      );
    } else {
      await testFactory(fixture.server(record))(bb);
      assert.deepEqual(trace, ["disk:value", "named:value", "other:value"]);
      let echo;
      const stage = createClientRegistry().stage(
        "archive",
        owner.signal,
        async () => {},
      );
      collectPluginAppRegistrations(
        fixture.app((read) => {
          echo = read;
        }),
        undefined,
        undefined,
        {
          signal: owner.signal,
          call: (id, method, input) => {
            assert.equal(id, "archive");
            assert.equal(method, "data.echo");
            return harness.callRpc(method, input);
          },
        },
        stage.binding,
      );
      stage.commit();
      assert.equal(await echo("app"), "app");
      await assert.rejects(echo(123), { code: "invalid_input" });
      owner.abort();
      await assert.rejects(echo("stale"), { name: "AbortError" });
    }
    assert.equal(await worker.experimental_call("echo", "worker"), "worker");
    await assert.rejects(worker.experimental_call("echo", 1));
  } finally {
    owner.abort();
    await worker.experimental_dispose();
    await harness.dispose();
  }
  assert.deepEqual(trace.slice(-2), ["worker stopped", "dispose"]);
  console.log("SDK " + version + ": server, app and worker passed");
}

for (const version of ["0.6.304", "0.6.312", "0.6.318", "0.6.320"])
  await run(version);
