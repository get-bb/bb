import { once } from "node:events";
import { expect, it, vi } from "vitest";
import WebSocket from "ws";
import {
  startTestServer,
  installTestBuiltinPlugin,
} from "../helpers/test-app.js";

it("requires a gate lease and returns the same plugin RPC result as HTTP", async () => {
  vi.stubEnv("BB_CONNECT_WS_READ_PILOT", "1");
  const server = await startTestServer();
  const headers = {
    origin: server.baseUrl,
    "x-bb-tunnel-marker": server.deps.access.tunnelMarker,
    "x-bb-gate-auth": "session",
  };
  const url = server.baseUrl.replace("http:", "ws:") + "/ws/reads-v1";
  const ws = new WebSocket(url, {
    headers: { ...headers, "x-bb-gate-read-until": String(Date.now() + 30000) },
  });
  try {
    const [hello] = await once(ws, "message");
    expect(JSON.parse(String(hello))).toEqual({ ready: true });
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
    ws.send(JSON.stringify({ id: 1, method: "svc.bb--git.status", body }));
    const [raw] = await reply;
    const frame = JSON.parse(String(raw));
    expect(frame.id).toBe(1);
    expect(rpc.status).toBe(200);
    expect(frame.status).toBe(rpc.status);
    expect(JSON.parse(frame.body)).toEqual(await rpc.json());
    const denied = new WebSocket(url, { headers });
    await expect(once(denied, "open")).rejects.toThrow(/403/);
  } finally {
    ws.terminate();
    vi.unstubAllEnvs();
    await server.close();
  }
});
