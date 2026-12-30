import { afterEach, expect, it, vi } from "vitest";
import { createSocketReads } from "./socket-reads.js";
afterEach(() => vi.useRealTimers());
it("dispatches a fixed read only and closes on an unrecognized method", async () => {
  const socket = { send: vi.fn(), close: vi.fn() };
  const dispatch = vi.fn(async () => Response.json({ ok: true }));
  const reads = createSocketReads(Date.now() + 30000, dispatch);
  reads.open(socket);
  reads.message(
    socket,
    JSON.stringify({ id: 1, method: "svc.connect.status", body: "null" }),
  );
  await vi.waitFor(() => expect(socket.send).toHaveBeenCalledTimes(2));
  expect(dispatch).toHaveBeenCalledWith(
    "/api/v1/plugins/connect/rpc/svc.connect.status",
    "null",
    expect.any(AbortSignal),
  );
  reads.message(
    socket,
    JSON.stringify({ id: 2, method: "svc.bb--git.commit", body: "{}" }),
  );
  expect(socket.close).toHaveBeenCalled();
  expect(dispatch).toHaveBeenCalledOnce();
});
it("does not dispatch after the gate lease expires", () => {
  vi.useFakeTimers();
  const socket = { send: vi.fn(), close: vi.fn() };
  const dispatch = vi.fn();
  const reads = createSocketReads(Date.now() + 1000, dispatch);
  reads.open(socket);
  vi.advanceTimersByTime(1000);
  reads.message(
    socket,
    JSON.stringify({ id: 1, method: "svc.connect.status", body: "null" }),
  );
  expect(dispatch).not.toHaveBeenCalled();
  expect(socket.close).toHaveBeenCalledOnce();
});

it("stops dispatch and cancels the four active reads on overflow", async () => {
  const socket = { send: vi.fn(), close: vi.fn() };
  const dispatch = vi.fn(
    async (_path: string, _body: string, signal: AbortSignal) =>
      new Promise<Response>((resolve) =>
        signal.addEventListener(
          "abort",
          () => resolve(Response.json({ ok: true })),
          { once: true },
        ),
      ),
  );
  const reads = createSocketReads(Date.now() + 30000, dispatch);
  reads.open(socket);
  for (let id = 1; id <= 5; id++)
    reads.message(
      socket,
      JSON.stringify({ id, method: "svc.bb--git.repos", body: '"env"' }),
    );
  expect(dispatch).toHaveBeenCalledTimes(4);
  expect(dispatch.mock.calls.every(([, , signal]) => signal.aborted)).toBe(
    true,
  );
  await Promise.resolve();
  expect(socket.close).toHaveBeenCalledOnce();
  expect(socket.send).toHaveBeenCalledOnce();
});
