import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createClientRegistry,
  collectPluginAppRegistrations,
} from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { testFactory } from "@get-bb/plugin-sdk/next";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk/testing";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";

async function archived(version) {
  const bytes = readFileSync(
    new URL("./archive/" + version + ".bundle", import.meta.url),
  );
  return import("data:text/javascript;base64," + bytes.toString("base64"));
}
async function run(version) {
  const fixture = await archived(version);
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

async function archivedResources() {
  const fixture = await archived("0.6.321");
  const { bb, harness } = createFakePluginHost({
    pluginId: "archive",
    agentSkillIds: ["legacy"],
  });
  try {
    await testFactory(fixture.entry)(bb);
    const context = makePluginAgentConfigurationContext();
    const r = harness.registrations;
    assert.deepEqual(r.agentConfigurationProvider(context).skills, ["legacy"]);
    assert.equal(r.instructionProvider({ threadId: "t", projectId: "p" }), "p");
    assert.equal(r.experimental_mcpServersProvider(context)[0].name, "demo");
    assert.equal(
      (
        await harness.behavior.resolveProviderEnv("demo", {
          hostId: "h",
          threadId: null,
          projectId: null,
        })
      )[0].value,
      "h",
    );
    assert.equal(
      (await harness.behavior.resolveProviderEnvHealth("demo", { hostId: "h" }))
        .label,
      "ok",
    );
    const ids = ["t", "t", "p", "e", "h", "s", "demo"];
    const methods = [
      "threads.send",
      "threads.getPluginMetadata",
      "projects.get",
      "environments.experimental_repos",
      "hosts.get",
      "terminals.get",
      "providers.models",
    ];
    const fields = [
      "threadId",
      "threadId",
      "projectId",
      "environmentId",
      "hostId",
      "terminalId",
      "providerId",
    ];
    for (const [i, method] of methods.entries())
      harness.sdk.stub(method, async (input) => input[fields[i]]);
    assert.deepEqual(await fixture.read(), ids);
  } finally {
    await harness.dispose();
  }
  await assert.rejects(fixture.read(), { name: "AbortError" });
  console.log(
    "SDK 0.6.321: five contribution slots and all six byId families passed",
  );
}
await archivedResources();

async function archivedDirect() {
  const fixture = await archived("0.6.324");
  const { bb, harness } = createFakePluginHost({ pluginId: "archive" });
  const owner = new AbortController();
  let stopped = 0;
  const worker = experimental_createHostEntryHarness(
    fixture.worker(() => {
      stopped++;
    }),
  );
  try {
    harness.sdk.stub("hosts.get", async ({ hostId }) => ({
      name: "host:" + hostId,
    }));
    await testFactory(fixture.server)(bb);
    assert.equal(
      harness.registrations.instructionProvider({ projectId: "p" }),
      "project:p",
    );
    const stage = createClientRegistry().stage(
      "archive",
      owner.signal,
      async () => {},
    );
    collectPluginAppRegistrations(
      fixture.default,
      undefined,
      undefined,
      {
        signal: owner.signal,
        call: (id, method, input) => {
          assert.equal(id, "archive");
          assert.equal(method, "lookup");
          return harness.callRpc(method, input);
        },
      },
      stage.binding,
    );
    stage.commit();
    assert.equal(await fixture.client.label("h"), "host:h");
    await assert.rejects(fixture.client.label(123), { code: "invalid_input" });
    assert.equal(await worker.experimental_call("echo", "worker"), "worker");
    await assert.rejects(worker.experimental_call("echo", false));
  } finally {
    owner.abort();
    await worker.experimental_dispose();
    await harness.dispose();
  }
  await assert.rejects(fixture.client.label("stale"), { name: "AbortError" });
  assert.equal(stopped, 1);
  console.log(
    "SDK 0.6.324: direct IDs, service alias, contribution and worker passed",
  );
}
await archivedDirect();
