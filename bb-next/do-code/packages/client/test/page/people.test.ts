// Where a launched thread lives: the statement the sending tab made for that very launch, and
// the person's own workspace when there is none. Two tabs of one browser can hold one draft,
// under one thread id, and show different places for it.
import { describe, expect, it } from "vitest";
import { createPersonHubs } from "../../src/page/hub.ts";
import type { ThreadSummary } from "@do-code/protocol";
import { emptyState, fromGateway, summaryOf } from "./harness.ts";

const USER = "user_1";
const TEAM = "ws_harbor";
const DRAFT = "thr_shared_draft";
const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** One person in a team, a gateway that keeps what `threads.create` was given, and their tabs. */
const person = (
  teams: { id: string; kind: string }[] = [
    { id: "ws_own", kind: "personal" },
    { id: TEAM, kind: "team" },
  ],
) => {
  const created: Record<string, unknown>[] = [];
  const threads = new Map<string, ThreadSummary>();
  /**
   * What the gateway was told of where a thread about to be launched lives, by thread and start
   * (`threads.setDestination`), answering a turn later as a database does; it can be made to fail.
   */
  const told = new Map<string, { workspaceId: string | null; private: boolean }>();
  let broken = false;
  const slow = async () => {
    await turn();
    if (broken) throw new Error("The database is away.");
  };
  const keyOf = (threadId: string, start: { messageId?: unknown; command?: unknown }) =>
    `${threadId}:${typeof start.messageId === "string" ? start.messageId : start.command === true ? "command" : ""}`;
  /** A tab's `PUT /api/v1/threads/<id>/destination`. */
  const say = async (
    threadId: string,
    body: { workspaceId: string | null; private: boolean; messageId?: string; command?: true },
  ) => {
    await slow();
    const { messageId, command, ...home } = body;
    if (home.workspaceId === null) told.delete(keyOf(threadId, { messageId, command }));
    else told.set(keyOf(threadId, { messageId, command }), home);
  };
  const gateway = {
    user: { id: USER },
    call: async (path: string, init?: RequestInit) => {
      const op = decodeURIComponent(path.split("/").at(-1)!);
      const input = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const id = String(input.threadId ?? input.id ?? "");
      if (op === "workspaces.list") return Response.json({ workspaces: teams });
      if (op === "threads.destination") {
        if (broken) return Response.json({ error: "The database is away." }, { status: 500 });
        await turn();
        return Response.json({
          home: told.get(keyOf(id, input)) ?? { workspaceId: null, private: false },
        });
      }
      if (op === "threads.list")
        return Response.json({ threads: input.archived === true ? [] : [...threads.values()] });
      if (op === "threads.create") {
        created.push(input);
        threads.set(id, summaryOf({ id }));
        return Response.json(threads.get(id));
      }
      if (op === "threads.get")
        return threads.has(id)
          ? Response.json(threads.get(id))
          : Response.json({ error: "No such thread" }, { status: 404 });
      if (op === "threads.state") return Response.json(emptyState());
      return Response.json({ ok: true });
    },
  };
  const { viewer, threadEvents } = fromGateway(gateway);
  const commands = createPersonHubs({ pollMs: 60_000, lingerMs: 0, threadEvents }).commands(viewer);
  const base = { model: { model: "anthropic/claude" }, interactionMode: "default" };
  /** A tab: it shows a place for a draft, says it for the message it sends, and launches. */
  const tab = (name: string, home: { workspaceId: string | null; private: boolean }) => {
    const messageId = `msg_${name}`;
    return {
      says: (threadId = DRAFT) => say(threadId, { ...home, messageId }),
      /** Resolves with what `threads.create` was given for this launch. */
      launches: async (threadId = DRAFT) => {
        await commands.launch({
          ...base,
          threadId,
          messageId,
          text: `from ${name}`,
          attachments: [],
        });
        return created.findLast((input) => input.id === threadId)!;
      },
    };
  };
  /** Where the newest thread was created: what the backend was told of workspace and privacy. */
  const landed = () => {
    const { workspaceId, private: hidden } = created.at(-1) as {
      workspaceId?: string;
      private?: boolean;
    };
    return { workspaceId: workspaceId ?? null, private: hidden === true };
  };
  return {
    say,
    told,
    fail: (now: boolean) => void (broken = now),
    tab,
    landed,
    created,
    commands,
    base,
  };
};

const HARBOR_PRIVATE = { workspaceId: TEAM, private: true };
const HARBOR = { workspaceId: TEAM, private: false };
const PERSONAL = { workspaceId: null, private: false };

describe("two tabs with one draft, showing different places", () => {
  it("launches from the first tab where the first tab said, whatever the second said after it", async () => {
    const { tab, landed } = person();
    const first = tab("first", HARBOR_PRIVATE);
    const second = tab("second", PERSONAL);
    await first.says();
    await second.says();
    await first.launches();
    expect(landed()).toEqual(HARBOR_PRIVATE);
  });

  it("launches from the second tab where the second tab said, whatever the first said", async () => {
    const { tab, landed } = person();
    const first = tab("first", HARBOR_PRIVATE);
    const second = tab("second", PERSONAL);
    await first.says();
    await second.says();
    await second.launches();
    expect(landed()).toEqual(PERSONAL);

    const again = person();
    await again.tab("first", PERSONAL).says();
    const team = again.tab("second", HARBOR);
    await team.says();
    await team.launches();
    expect(again.landed()).toEqual(HARBOR);
  });

  it("never shows a private draft to the team, in any order of what the two tabs say and send", async () => {
    // The private tab says before it launches; the other tab's words fall anywhere around them.
    const orders = [
      ["hidden.says", "open.says", "hidden.launches"],
      ["open.says", "hidden.says", "hidden.launches"],
      ["hidden.says", "hidden.launches", "open.says"],
      ["open.says", "open.launches", "hidden.says", "hidden.launches"],
    ];
    for (const order of orders) {
      const { tab } = person();
      const tabs = { hidden: tab("hidden", HARBOR_PRIVATE), open: tab("open", HARBOR) };
      let made: Record<string, unknown> | undefined;
      for (const step of order) {
        const [who, what] = step.split(".") as ["hidden" | "open", "says" | "launches"];
        const answer = await tabs[who][what]();
        if (step === "hidden.launches") made = answer as Record<string, unknown>;
      }
      expect(made, order.join(", ")).toMatchObject({ workspaceId: TEAM, private: true });
    }
    // Said by both at once and sent by both at once: each launch still reads its own.
    const { tab } = person();
    const hidden = tab("hidden", HARBOR_PRIVATE);
    const open = tab("open", HARBOR);
    await Promise.all([hidden.says(), open.says()]);
    const [secret, shared] = await Promise.all([hidden.launches(), open.launches()]);
    expect(secret).toMatchObject({ id: DRAFT, workspaceId: TEAM, private: true });
    expect(shared).toMatchObject({ id: DRAFT, workspaceId: TEAM });
    expect(shared).not.toHaveProperty("private");
  });

  it("makes the thread the person's own when the private tab could not say, though another tab said the team", async () => {
    const { tab, landed, fail } = person();
    const hidden = tab("hidden", HARBOR_PRIVATE);
    const open = tab("open", HARBOR);
    fail(true);
    await expect(hidden.says()).rejects.toThrow();
    fail(false);
    await open.says();
    await hidden.launches();
    expect(landed()).toEqual(PERSONAL);
  });
});

describe("a launch's place", () => {
  it("is the person's own when nothing was said for it, and when what was said cannot be read", async () => {
    const { tab, landed, fail } = person();
    await tab("silent", HARBOR).launches("thr_silent");
    expect(landed()).toEqual(PERSONAL);

    const hidden = tab("hidden", HARBOR_PRIVATE);
    await hidden.says("thr_unread");
    fail(true);
    await hidden.launches("thr_unread");
    expect(landed()).toEqual(PERSONAL);
  });

  it("is the person's own when the team is no longer theirs", async () => {
    const { tab, landed } = person([{ id: "ws_own", kind: "personal" }]);
    const left = tab("left", HARBOR);
    await left.says();
    await left.launches();
    expect(landed()).toEqual(PERSONAL);
  });

  it("of a thread made by command is what was said for the command, never what a draft's launch was told", async () => {
    const { tab, landed, commands, base, say } = person();
    const create = (threadId: string) => commands.create({ ...base, threadId });
    // A statement for a launch's message is not the command's: the thread is the person's own.
    await tab("first", HARBOR).says();
    await create(DRAFT);
    expect(landed()).toEqual(PERSONAL);
    // A plan carried out in a new thread: its tab said where the plan's thread lives.
    await say("thr_plan", { ...HARBOR_PRIVATE, command: true });
    await create("thr_plan");
    expect(landed()).toEqual(HARBOR_PRIVATE);
    // And a launch does not read the command's.
    await say("thr_other", { ...HARBOR, command: true });
    await tab("silent", HARBOR).launches("thr_other");
    expect(landed()).toEqual(PERSONAL);
  });

  it("keeps every statement of many made at once", async () => {
    const { tab, created } = person();
    const tabs = Array.from({ length: 12 }, (_, index) => ({
      id: `thr_${index}`,
      tab: tab(`t${index}`, index % 2 === 0 ? HARBOR_PRIVATE : HARBOR),
    }));
    await Promise.all(tabs.map(({ id, tab: each }) => each.says(id)));
    for (const { id, tab: each } of tabs) await each.launches(id);
    expect(created.map((input) => [input.id, input.workspaceId, input.private === true])).toEqual(
      tabs.map(({ id }, index) => [id, TEAM, index % 2 === 0]),
    );
  });
});
