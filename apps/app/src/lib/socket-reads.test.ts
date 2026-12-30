import { afterEach, expect, it, vi } from "vitest";
import { createReadPilot } from "./socket-reads";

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
  const pilot = createReadPilot(connect);
  const send = (data: unknown) =>
    socket.onmessage({ data: JSON.stringify(data) });
  const read = (signal?: AbortSignal) =>
    pilot.read("bb--git", "svc.bb--git.status", '{"keys":["env1"]}', signal);
  return { socket, connect, pilot, send, read };
}
it("keeps writes and cold reads on HTTP and matches out-of-order replies", async () => {
  const { pilot, connect, read, send } = setup();
  expect(
    await pilot.read("bb--git", "svc.bb--git.commit", "{}"),
  ).toBeUndefined();
  expect(connect).not.toHaveBeenCalled();
  expect(await read()).toBeUndefined();
  send({ ready: true });
  const first = read(),
    second = read();
  send({ id: 2, status: 403, body: '{"ok":false}' });
  send({ id: 1, status: 200, body: '{"ok":true}' });
  expect((await second)?.status).toBe(403);
  expect(await (await first)?.json()).toEqual({ ok: true });
  pilot.close();
});
it("bounds pending reads, cancels callers and falls back on timeout without a reconnect loop", async () => {
  vi.useFakeTimers();
  const { read, send, connect, socket } = setup();
  await read();
  send({ ready: true });
  const controller = new AbortController();
  const aborted = read(controller.signal);
  controller.abort();
  expect(await aborted).toBeUndefined();
  const pending = Array.from({ length: 4 }, () => read());
  expect(await read()).toBeUndefined();
  expect(socket.send).toHaveBeenCalledTimes(5);
  await vi.advanceTimersByTimeAsync(5000);
  expect(await Promise.all(pending)).toEqual(Array(4).fill(undefined));
  await read();
  expect(connect).toHaveBeenCalledOnce();
});
