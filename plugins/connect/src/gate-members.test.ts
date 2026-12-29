import { afterEach, expect, it, vi } from "vitest";
import { GateMembersSync, type GateMembers } from "./gate-members.js";

function setUp() {
  const stored = new Map<string, unknown>();
  const sent: GateMembers[] = [];
  const state = {
    members: { accountIds: [], acceptsJoins: false } as GateMembers,
    serverId: "srv_1" as string | null,
    fails: false,
  };
  const start = () =>
    new GateMembersSync({
      kv: {
        get: async <T>(key: string) => stored.get(key) as T | undefined,
        set: async (key: string, value: unknown) => {
          stored.set(key, value);
        },
      },
      serverId: () => state.serverId,
      members: () => state.members,
      send: async (members) => {
        if (state.fails) throw new Error("offline");
        sent.push(members);
      },
      log: { warn: vi.fn() } as never,
      retryMs: 50,
    });
  return { state, sent, start };
}

afterEach(() => vi.useRealTimers());

it("never says anything for a bb with one person", async () => {
  const { sent, start } = setUp();
  await start().sync({ force: true });
  await start().sync();
  expect(sent).toEqual([]);
});

it("sends the whole list when it changes, at every connect, and once when it gets empty", async () => {
  const { sent, start, state } = setUp();
  const sync = start();
  state.members = { accountIds: ["acc_1"], acceptsJoins: false };
  await sync.sync();
  await sync.sync();
  expect(sent).toEqual([state.members]);
  await start().sync({ force: true });
  expect(sent).toHaveLength(2);

  state.members = { accountIds: [], acceptsJoins: false };
  await sync.sync();
  await sync.sync({ force: true });
  expect(sent).toHaveLength(3);
  expect(sent.at(-1)).toEqual(state.members);
});

it("sends the list again to another address", async () => {
  const { sent, start, state } = setUp();
  const sync = start();
  state.members = { accountIds: ["acc_1"], acceptsJoins: true };
  await sync.sync();
  state.serverId = null;
  await sync.sync();
  state.serverId = "srv_2";
  await sync.sync();
  expect(sent).toHaveLength(2);
});

it("tries again until the gate has the list", async () => {
  vi.useFakeTimers();
  const { sent, start, state } = setUp();
  const sync = start();
  state.members = { accountIds: ["acc_1"], acceptsJoins: false };
  state.fails = true;
  await sync.sync();
  await vi.advanceTimersByTimeAsync(60);
  expect(sent).toEqual([]);
  state.fails = false;
  await vi.advanceTimersByTimeAsync(60);
  expect(sent).toEqual([state.members]);
  sync.stop();
});
