import { afterEach, expect, it, vi } from "vitest";
import { createRpcTransport } from "./socket-rpc";

afterEach(() => vi.useRealTimers());
function setup() {
  const socket = {
    send: vi.fn(),
    close: vi.fn(),
    readyState: 1,
    bufferedAmount: 0,
    onmessage: (_event: { data: string }) => {},
    onclose: () => {},
  };
  const connect = vi.fn(() => socket as unknown as WebSocket);
  const transport = createRpcTransport(connect);
  const send = (data: unknown) =>
    socket.onmessage({ data: JSON.stringify(data) });
  const call = (signal?: AbortSignal) =>
    transport.call("example", "saveDraft", "{}", signal);
  return { socket, connect, transport, send, call };
}
it("waits for one handshake and correlates out-of-order results for different plugins", async () => {
  const { call, connect, transport, send } = setup();
  const first = call();
  const second = transport.call("other", "svc.other.status", "{}");
  expect(connect).toHaveBeenCalledOnce();
  send({ ready: true, leaseMs: 30000 });
  await Promise.resolve();
  send({ id: 2, status: 403, body: "{}" });
  send({ id: 1, status: 200, body: '{"ok":true}' });
  expect((await second)?.status).toBe(403);
  expect(await (await first)?.json()).toEqual({ ok: true });
  transport.retire();
});
it("returns to HTTP if no frame was sent or the server refused before dispatch", async () => {
  vi.useFakeTimers();
  const { call, send, socket, connect } = setup();
  const pending = call();
  await vi.advanceTimersByTimeAsync(1500);
  expect(await pending).toBeUndefined();
  expect(await call()).toBeUndefined();
  expect(socket.send).not.toHaveBeenCalled();
  expect(connect).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(31000);
  const declined = call();
  send({ ready: true, leaseMs: 30000 });
  await Promise.resolve();
  send({ id: 1, notDispatched: true });
  expect(await declined).toBeUndefined();
});
it("never falls back for a sent write on disconnect or abort", async () => {
  const { call, send, socket } = setup();
  const pending = call();
  send({ ready: true, leaseMs: 30000 });
  await Promise.resolve();
  const controller = new AbortController();
  const aborted = call(controller.signal);
  controller.abort();
  await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
  socket.onclose();
  await expect(pending).rejects.toThrow("Check the result");
  expect(socket.send).toHaveBeenCalledTimes(2);
});
it("drains a write admitted before lease rotation", async () => {
  vi.useFakeTimers();
  const { call, send, socket } = setup();
  const pending = call();
  send({ ready: true, leaseMs: 3000 });
  await vi.advanceTimersByTimeAsync(3100);
  expect(socket.close).not.toHaveBeenCalled();
  send({ id: 1, status: 200, body: "{}" });
  expect((await pending)?.status).toBe(200);
  expect(socket.close).toHaveBeenCalledOnce();
});
