import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

const Tools = z.object({
  tools: z.array(z.object({ name: z.string() }).loose()),
  nextCursor: z.string().optional(),
});
const Resources = z.object({
  resources: z.array(z.object({ uri: z.string() }).loose()),
  nextCursor: z.string().optional(),
});

it("a native agent gets every tool and resource of a server that pages its lists, and bb harness finds a tool from a later page", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Whole", { notes: true });
  await rig.addFakeServer("Paged", { notes: true, pageSize: 2 });
  const agent = await rig.startNativeAgent();

  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const page = Tools.parse(
      await agent.result("tools/list", cursor === undefined ? {} : { cursor }),
    );
    names.push(...page.tools.map((tool) => tool.name));
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  const of = (prefix: string) =>
    names
      .filter((name) => name.startsWith(prefix))
      .map((name) => name.slice(prefix.length))
      .sort();
  const upstreamTools = of("whole__").map((name) => "paged__" + name);
  expect(of("paged__")).toEqual(of("whole__"));
  expect(upstreamTools.length).toBeGreaterThan(4);

  const uris = Resources.parse(
    await agent.result("resources/list"),
  ).resources.map((resource) => resource.uri);
  const under = (prefix: string) =>
    uris
      .filter((uri) => uri.startsWith(prefix))
      .map((uri) => uri.slice(prefix.length))
      .sort();
  expect(under("whole+").length).toBeGreaterThan(0);
  expect(under("paged+")).toEqual(under("whole+"));

  const last = upstreamTools.at(-1)!.slice("paged__".length);
  const found = await rig.runHarnessScript(
    `return await tools.bb_mcp_search_tools({ query: "${last}" });`,
  );
  expect(found.answer).toContain("paged__" + last);
}, 120000);

for (const mode of ["legacy", "modern"] as const) {
  it(`a native agent subscribed to a ${mode} server's resource is told when it changes, under bb's address, and unsubscribing stops it`, async ({
    onTestFinished,
  }) => {
    const rig = await startGatewayRig(onTestFinished);
    const { upstream } = await rig.addFakeServer("Feed", {
      mode,
      notes: true,
      subscriptions: true,
    });
    const agent = await rig.startNativeAgent();
    const capabilities = (await agent.server()).capabilities;
    expect(capabilities).toMatchObject({ resources: { subscribe: true } });

    await agent.result("resources/subscribe", {
      uri: "feed+fixture://notes/alpha",
    });
    if (mode === "legacy") {
      await expect
        .poll(() => upstream.subscriptions.subscribed, { timeout: 10000 })
        .toContain("fixture://notes/alpha");
    }
    const updated = async () =>
      (await agent.notifications()).filter(
        (entry) => entry.method === "notifications/resources/updated",
      );
    await expect
      .poll(
        async () => {
          upstream.updateResource("fixture://notes/alpha");
          return JSON.stringify(await updated());
        },
        { timeout: 15000, interval: 500 },
      )
      .toContain('"uri":"feed+fixture://notes/alpha"');
    expect(JSON.stringify(await updated())).not.toContain(
      '"uri":"fixture://notes/alpha"',
    );

    await agent.result("resources/unsubscribe", {
      uri: "feed+fixture://notes/alpha",
    });
    if (mode === "legacy") {
      await expect
        .poll(() => upstream.subscriptions.unsubscribed, { timeout: 10000 })
        .toContain("fixture://notes/alpha");
    }
    const before = (await updated()).length;
    upstream.updateResource("fixture://notes/alpha");
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect((await updated()).length).toBe(before);
  }, 120000);
}

it("a native agent gets a server's log messages during a call at the level it set", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Logs", { logging: true });
  const agent = await rig.startNativeAgent();
  expect((await agent.server()).capabilities).toMatchObject({ logging: {} });
  await agent.result("logging/setLevel", { level: "info" });
  expect(
    await agent.result("tools/call", {
      name: "logs__log_steps",
      arguments: {},
    }),
  ).toMatchObject({ content: [{ type: "text", text: "logged" }] });
  const messages = (await agent.notifications())
    .filter((entry) => entry.method === "notifications/message")
    .map((entry) => JSON.stringify(entry.params));
  expect(messages.join("\n")).toContain("step at info");
  expect(messages.join("\n")).toContain("step at warning");
  expect(messages.join("\n")).not.toContain("step at debug");
}, 120000);
