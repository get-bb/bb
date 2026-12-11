import { createFakeServer } from "bb-plugin-bb--mcp-gateway/src/testing/fake-server.js";
import { listen } from "bb-plugin-bb--mcp-gateway/src/testing/listen.js";
import { expect, it } from "vitest";
import { z } from "zod";
import { startGatewayRig } from "../helpers/mcp-gateway-agents.js";
import { waitFor } from "../helpers/server-placed.js";

const Rpc = z.object({ method: z.string() }).loose();

async function rpcMethod(request: Request): Promise<string | null> {
  if (request.method !== "POST") return null;
  const parsed = Rpc.safeParse(
    await request
      .clone()
      .json()
      .catch(() => null),
  );
  return parsed.success ? parsed.data.method : null;
}

it("archiving a native agent's thread while the server's answer to a task-creating call is still on its way cancels the task once the handle arrives", async ({
  onTestFinished,
}) => {
  const rig = await startGatewayRig(onTestFinished);
  const socket = await listen();
  onTestFinished(async () => {
    await socket.close();
  });
  const upstream = createFakeServer({
    mode: "modern",
    name: "jobs",
    tasks: true,
  });
  onTestFinished(async () => {
    await upstream.close();
  });
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = 0;
  socket.handle(async (input, init) => {
    const request = new Request(input, init);
    if ((await rpcMethod(request)) !== "tools/call")
      return upstream.fetch(request);
    held += 1;
    const answer = await upstream.fetch(request);
    await released;
    return answer;
  });
  await rig.rpc("connections.add", {
    name: "Jobs",
    url: socket.origin + "/mcp",
  });

  const agent = await rig.startNativeAgent();
  const calling = agent.request("tools/call", {
    name: "jobs__long_job",
    arguments: { delayMs: 30000 },
  });
  await waitFor(
    "the server to create the task while its answer is held",
    () => upstream.tasks.tasks.size === 1 && held === 1,
    20000,
  );

  const response = await fetch(
    new URL(
      "/api/v1/threads/" + agent.threadId + "/archive-all",
      rig.server.baseUrl,
    ),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: rig.server.localAuthorization,
        "x-bb-app-surface": "web",
      },
    },
  );
  expect(response.ok).toBe(true);
  const settled = JSON.stringify(await calling);
  expect(settled).not.toContain("long job done");
  expect(settled).not.toContain('"taskId"');
  expect(upstream.tasks.cancels).toEqual([]);

  release();
  await waitFor(
    "bb to cancel the task once its handle arrives",
    () => upstream.tasks.cancels.length === 1,
    20000,
  );
  expect([...upstream.tasks.tasks.values()].map((task) => task.status)).toEqual(
    ["cancelled"],
  );
}, 120000);
