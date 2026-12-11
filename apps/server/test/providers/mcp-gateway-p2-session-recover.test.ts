import { expect, it } from "vitest";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";

it("a native Claude thread's MCP session survives reloads of the gateway plugin: calls that arrive together after a reload all answer under the same session, and so does the next reload", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  await rig.addFakeServer("Notes");
  const agent = await rig.startNativeAgent();

  const echo = async (text: string) =>
    JSON.stringify(
      await agent.request("tools/call", {
        name: "notes__echo",
        arguments: { text },
      }),
    );

  expect(await echo("before")).toContain("echo(modern): before");
  const session = (await agent.server()).session;
  expect(session).not.toBeNull();

  const first = await rig.server.pluginService.reload("bb--mcp-gateway");
  expect(first.ok).toBe(true);

  const together = await Promise.all(
    ["a", "b", "c", "d"].map((text) => echo("together " + text)),
  );
  for (const [index, text] of ["a", "b", "c", "d"].entries()) {
    expect(together[index]).toContain("echo(modern): together " + text);
    expect(together[index]).not.toContain("Session not found");
  }
  expect((await agent.server()).session).toBe(session);

  const listed = JSON.stringify(await agent.request("tools/list", {}));
  expect(listed).toContain("notes__echo");

  const second = await rig.server.pluginService.reload("bb--mcp-gateway");
  expect(second.ok).toBe(true);
  expect(await echo("after two reloads")).toContain(
    "echo(modern): after two reloads",
  );
  expect((await agent.server()).session).toBe(session);
});
