import { afterEach, expect, it, vi } from "vitest";
import { socketRpcConcurrency } from "@bb/server-contract";
import { createSocketRpc } from "./socket-rpc.js";
afterEach(() => vi.useRealTimers());
const request = (id: number, method = "save") =>
  JSON.stringify({ id, pluginId: "third-party", method, body: "{}" });

it("routes any plugin method only through the fixed RPC path and checks the switch per request", async () => {
  const socket = { send: vi.fn(), close: vi.fn() };
  let enabled = true;
  const dispatch = vi.fn(async () => Response.json({ ok: true }));
  const rpc = createSocketRpc(Date.now() + 30000, () => enabled, dispatch);
  rpc.open(socket);
  rpc.message(socket, request(1));
  await vi.waitFor(() => expect(socket.send).toHaveBeenCalledTimes(2));
  expect(dispatch).toHaveBeenCalledWith(
    "/api/v1/plugins/third-party/rpc/save",
    "{}",
    expect.any(AbortSignal),
  );
  enabled = false;
  rpc.message(socket, request(2));
  expect(socket.send).toHaveBeenLastCalledWith(
    JSON.stringify({ id: 2, notDispatched: true }),
  );
  rpc.message(socket, request(3, "../other"));
  expect(socket.close).toHaveBeenCalledOnce();
  expect(dispatch).toHaveBeenCalledOnce();
});
it("stops new admissions after the gate lease expires", () => {
  vi.useFakeTimers();
  const socket = { send: vi.fn(), close: vi.fn() };
  const dispatch = vi.fn();
  const rpc = createSocketRpc(Date.now() + 1000, () => true, dispatch);
  rpc.open(socket);
  vi.advanceTimersByTime(1001);
  rpc.message(socket, request(1));
  expect(dispatch).not.toHaveBeenCalled();
  expect(socket.send).toHaveBeenLastCalledWith(
    JSON.stringify({ id: 1, notDispatched: true }),
  );
  vi.advanceTimersByTime(2000);
  expect(socket.close).toHaveBeenCalledOnce();
});
it("declines overflow without losing admitted requests", () => {
  const socket = { send: vi.fn(), close: vi.fn() };
  const dispatch = vi.fn(async () => Response.json({ ok: true }));
  const rpc = createSocketRpc(Date.now() + 30000, () => true, dispatch);
  rpc.open(socket);
  for (let id = 1; id <= socketRpcConcurrency + 1; id++)
    rpc.message(socket, request(id));
  expect(dispatch).toHaveBeenCalledTimes(socketRpcConcurrency);
  expect(socket.send).toHaveBeenLastCalledWith(
    JSON.stringify({ id: socketRpcConcurrency + 1, notDispatched: true }),
  );
  rpc.dispose();
});
