// Whether a launched thread is private: shared with everyone here, and private only where the
// sending tab said so for that very launch. The page always says which, so the person's default
// (`defaults.private`) never decides it.
import { describe, expect, it } from "vitest";
import { createPersonHubs } from "../../src/page/hub.ts";
import type { ThreadSummary } from "@do-code/protocol";
import { emptyState, fromGateway, summaryOf } from "./harness.ts";

const DRAFT = "thr_draft";

/** One person, a gateway that keeps what `threads.create` was given, and their page's commands. */
const person = () => {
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
  const commands = createPersonHubs({ pollMs: 60_000, lingerMs: 0, threadEvents }).commands(viewer);
  const base = { model: { model: "anthropic/claude" }, interactionMode: "default" };
  const launch = (threadId = DRAFT, messageId = "msg_1") =>
    commands.launch({ ...base, threadId, messageId, text: "hi", attachments: [] });
  /** What the backend was told of the newest thread's privacy (absent: the person's default). */
  const landed = () => (created.at(-1) as { private?: boolean }).private;
  return { commands, base, launch, landed, created };
};

describe("a new thread's place", () => {
  it("is shared with everyone when nothing was said, said so to the backend", async () => {
    const { launch, landed } = person();
    await launch();
    expect(landed()).toBe(false);
  });

  it("is private where the tab said so for this launch, and only for it", async () => {
    const { commands, launch, landed } = person();
    commands.sayPlace(DRAFT, { messageId: "msg_1" }, true);
    // Said for another message of the same draft: not this launch's.
    commands.sayPlace("thr_other", { messageId: "msg_2" }, true);
    await launch("thr_other", "msg_3");
    expect(landed()).toBe(false);
    await launch();
    expect(landed()).toBe(true);
    // What was said is used once.
    await launch(DRAFT, "msg_1");
    expect(landed()).toBe(false);
  });

  it("of a thread made by command is what was said for the command, never a launch's", async () => {
    const { commands, base, landed } = person();
    commands.sayPlace("thr_plan", { messageId: "msg_1" }, true);
    await commands.create({ ...base, threadId: "thr_plan" });
    expect(landed()).toBe(false);
    commands.sayPlace("thr_plan2", { command: true }, true);
    await commands.create({ ...base, threadId: "thr_plan2" });
    expect(landed()).toBe(true);
  });
});
