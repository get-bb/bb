import { once } from "node:events";
import { expect, it } from "vitest";
import WebSocket from "ws";
import {
  startTestServer,
  installTestBuiltinPlugin,
} from "../helpers/test-app.js";

it("requires a gate lease and returns the same plugin RPC result as HTTP", async () => {
  const server = await startTestServer();
  const update = async (connectWebSockets: boolean) => {
    const response = await server.app.request("/api/v1/settings/experiments", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ connectWebSockets }),
    });
    expect(response.status).toBe(200);
  };
  const headers = {
    origin: server.baseUrl,
    "x-bb-tunnel-marker": server.deps.access.tunnelMarker,
    "x-bb-gate-auth": "session",
  };
  const url = server.baseUrl.replace("http:", "ws:") + "/ws/plugin-rpc-v1";
  const open = () =>
    new WebSocket(url, {
      headers: {
        ...headers,
        "x-bb-gate-rpc-until": String(Date.now() + 30000),
      },
    });
  await expect(once(open(), "open")).rejects.toThrow(/403/);
  await update(true);
  const ws = open();
  try {
    const [hello] = await once(ws, "message");
    expect(JSON.parse(String(hello))).toMatchObject({ ready: true });
    server.pluginService.bindSdk({ baseUrl: server.baseUrl });
    await installTestBuiltinPlugin(server, "git");
    const body = JSON.stringify({ keys: ["env_missing"] });
    const rpc = await fetch(
      server.baseUrl + "/api/v1/plugins/bb--git/rpc/svc.bb--git.status",
      {
        headers: { ...headers, "content-type": "application/json" },
        method: "POST",
        body,
      },
    );
    const reply = once(ws, "message");
    ws.send(
      JSON.stringify({
        id: 1,
        pluginId: "bb--git",
        method: "svc.bb--git.status",
        body,
      }),
    );
    const [raw] = await reply;
    const frame = JSON.parse(String(raw));
    expect(frame.id).toBe(1);
    expect(rpc.status).toBe(200);
    expect(frame.status).toBe(rpc.status);
    expect(JSON.parse(frame.body)).toEqual(await rpc.json());
    await update(false);
    const off = once(ws, "message");
    ws.send(
      JSON.stringify({
        id: 2,
        pluginId: "bb--git",
        method: "svc.bb--git.status",
        body,
      }),
    );
    expect(JSON.parse(String((await off)[0]))).toEqual({
      id: 2,
      notDispatched: true,
    });
    await update(true);
    const denied = new WebSocket(url, { headers });
    await expect(once(denied, "open")).rejects.toThrow(/403/);
  } finally {
    ws.terminate();

    await server.close();
  }
});
