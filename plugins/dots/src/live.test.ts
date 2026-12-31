import { vi, it, expect, afterEach } from "vitest";
import { client, type Binding } from "./api";
import { createLive } from "./live";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("accepts only the watched Dot's heartbeats, expires them and clears the session", async () => {
  vi.useFakeTimers();
  class Socket {
    static current: Socket;
    send = vi.fn();
    close = vi.fn();
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    constructor() {
      Socket.current = this;
    }
  }
  vi.stubGlobal("WebSocket", Socket);
  const session = new AbortController();
  const b: Binding = {
    user: "owner",
    member: "agent",
    account: "test",
    room: "0".repeat(32),
    dot: {
      name: "Test",
      id: "leaf",
      shared: false,
      primary: true,
      paused: false,
    },
  };
  const api = client(
    { ...b, access: "mock", signal: session.signal },
    session.signal,
  );
  vi.spyOn(api, "socket").mockResolvedValue("wss://ws.chatgpt.com/mock");
  const wake = vi.fn();
  const live = createLive(vi.fn(), wake);
  live.watch("t", b, session.signal, api);
  await vi.advanceTimersByTimeAsync(0);
  const ws = Socket.current;
  ws.onopen?.();
  const topic_id = "calpico-chatgpt-messaging";
  expect(ws.send.mock.calls[0][0]).toContain(topic_id);
  const push = (body: object, type = "calpico-is-responding-heartbeat") =>
    ws.onmessage?.({
      data: JSON.stringify([
        {
          topic_id,
          payload: {
            type,
            payload: {
              room_id: b.room,
              source: { role: "user", account_user_id: b.member },
              ...body,
            },
          },
        },
      ]),
    });
  push({ room_id: "other" });
  push({ source: { role: "user", account_user_id: "owner" } });
  expect(live.status("t")).toBeNull();
  live.delivered("t");
  expect(live.status("t")?.emoji).toBe("🤔");
  push({
    typing: false,
    progress: {
      revision: 3,
      inline: { image: { type: "emoji", emoji: "🧐" } },
    },
  });
  push({ typing: false, progress: { revision: 2 } });
  expect(live.status("t")?.emoji).toBe("🧐");
  vi.advanceTimersByTime(7000);
  live.tick();
  expect(live.status("t")).toBeNull();
  push({ typing: false });
  expect(live.status("t")).toBeNull();
  push({ typing: true });
  vi.advanceTimersByTime(7000);
  push({ typing: false });
  vi.advanceTimersByTime(2500);
  live.tick();
  expect(live.status("t")).not.toBeNull();
  push({}, "calpico-message-add");
  expect(wake).toHaveBeenCalledWith("t");
  live.replied("t");
  push({ typing: false });
  expect(live.status("t")).toBeNull();
  push({ typing: true });
  push({ typing: false });
  vi.advanceTimersByTime(6000);
  push({ typing: false });
  vi.advanceTimersByTime(3000);
  live.tick();
  expect(live.status("t")).toBeNull();
  push({}, "calpico-message-update");
  expect(wake).toHaveBeenCalledWith("t");
  live.delivered("t");
  live.replied("t");
  expect(live.status("t")).toBeNull();
  push({ typing: true });
  session.abort();
  push({ typing: true });
  expect(live.status("t")).toBeNull();
  expect(ws.close).toHaveBeenCalledOnce();
});
