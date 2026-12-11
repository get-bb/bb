import { expect, it } from "vitest";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

it("a native agent keeps working through a restart of a legacy server: its next call starts a new upstream session, its resource subscription still reports changes, and a server that forgets every session gets a plain error and recovers", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const { upstream } = await rig.addFakeServer("Feed", {
    mode: "legacy",
    notes: true,
    subscriptions: true,
  });
  const agent = await rig.startNativeAgent();
  const echo = async (text: string) =>
    JSON.stringify(
      await agent.request("tools/call", {
        name: "feed__echo",
        arguments: { text },
      }),
    );

  expect(await echo("before")).toContain("echo(legacy): before");
  await agent.result("resources/subscribe", {
    uri: "feed+fixture://notes/alpha",
  });
  await expect
    .poll(() => upstream.subscriptions.subscribed, { timeout: 10000 })
    .toContain("fixture://notes/alpha");

  await upstream.restart();

  expect(await echo("after restart")).toContain("echo(legacy): after restart");
  const updates = async () =>
    (await agent.notifications()).filter(
      (entry) => entry.method === "notifications/resources/updated",
    ).length;
  const seen = await updates();
  await expect
    .poll(
      async () => {
        upstream.updateResource("fixture://notes/alpha");
        return updates();
      },
      { timeout: 15000, interval: 500 },
    )
    .toBeGreaterThan(seen);

  upstream.forgetSessions(true);
  const started = Date.now();
  const forgotten = await echo("forgotten");
  expect(Date.now() - started).toBeLessThan(10000);
  expect(forgotten).toContain("error");
  expect(forgotten).not.toContain("echo(legacy): forgotten");

  upstream.forgetSessions(false);
  await expect
    .poll(() => echo("recovered"), { timeout: 15000, interval: 500 })
    .toContain("echo(legacy): recovered");
}, 120000);
