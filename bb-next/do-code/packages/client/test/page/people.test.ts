// Where a launched thread lives: always the workspace the page acts in, the one its members
// share, and private only where the sending tab said so for that very launch. A person's own
// workspace is never where a thread starts.
import { describe, expect, it } from "vitest";
import { createPersonHubs } from "../../src/page/hub.ts";
import type { ThreadSummary } from "@do-code/protocol";
import { emptyState, fromGateway, summaryOf } from "./harness.ts";

const TEAM = "ws_harbor";
const DRAFT = "thr_draft";

/** One person, a gateway that keeps what `threads.create` was given, and their page's commands. */
const person = (workspace: string | null = TEAM) => {
  const created: Record<string, unknown>[] = [];
  const threads = new Map<string, ThreadSummary>();
  const gateway = {
    user: { id: "user_1" },
    call: async (path: string, init?: RequestInit) => {
      const op = decodeURIComponent(path.split("/").at(-1)!);
      const input = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const id = String(input.threadId ?? input.id ?? "");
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
  const commands = createPersonHubs({ pollMs: 60_000, lingerMs: 0, threadEvents }).commands(
    workspace === null ? viewer : { ...viewer, workspace },
  );
  const base = { model: { model: "anthropic/claude" }, interactionMode: "default" };
  const launch = (threadId = DRAFT, messageId = "msg_1") =>
    commands.launch({ ...base, threadId, messageId, text: "hi", attachments: [] });
  /** What the backend was told of the newest thread's workspace and privacy. */
  const landed = () => {
    const { workspaceId, private: hidden } = created.at(-1) as {
      workspaceId?: string;
      private?: boolean;
    };
    return { workspaceId: workspaceId ?? null, private: hidden === true };
  };
  return { commands, base, launch, landed, created };
};

describe("a new thread's place", () => {
  it("is the page's workspace, seen by everyone in it, when nothing was said", async () => {
    const { launch, landed } = person();
    await launch();
    expect(landed()).toEqual({ workspaceId: TEAM, private: false });
  });

  it("is private where the tab said so for this launch, and only for it", async () => {
    const { commands, launch, landed } = person();
    commands.sayPlace(DRAFT, { messageId: "msg_1" }, true);
    // Said for another message of the same draft: not this launch's.
    commands.sayPlace("thr_other", { messageId: "msg_2" }, true);
    await launch("thr_other", "msg_3");
    expect(landed()).toEqual({ workspaceId: TEAM, private: false });
    await launch();
    expect(landed()).toEqual({ workspaceId: TEAM, private: true });
    // What was said is used once.
    await launch(DRAFT, "msg_1");
    expect(landed()).toEqual({ workspaceId: TEAM, private: false });
  });

  it("of a thread made by command is what was said for the command, never a launch's", async () => {
    const { commands, base, landed } = person();
    commands.sayPlace("thr_plan", { messageId: "msg_1" }, true);
    await commands.create({ ...base, threadId: "thr_plan" });
    expect(landed()).toEqual({ workspaceId: TEAM, private: false });
    commands.sayPlace("thr_plan2", { command: true }, true);
    await commands.create({ ...base, threadId: "thr_plan2" });
    expect(landed()).toEqual({ workspaceId: TEAM, private: true });
  });

  it("is not named where the page has no workspace of its own", async () => {
    const { launch, landed } = person(null);
    await launch();
    expect(landed()).toEqual({ workspaceId: null, private: false });
  });
});
