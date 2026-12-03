// The page's panels (@do-code/client) follow the repository of the open thread, and the front
// is what hears the thread: its tool call's end, its run coming to rest, what it works on. The
// front tells the panels' looks so, and says what the page holds of the thread, so the panels
// never ask the thread what it works on, and nothing is asked while nothing happens.
import { createPanels, type RepositoryStatus } from "@do-code/client/panels";
import { besideOf } from "@do-code/client/beside";
import type { Resource, ThreadState } from "@do-code/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPersonHubs } from "../../src/page/hub.ts";
import { emptyState, fromGateway, summaryOf } from "./harness.ts";

const resource = (kind: string, data: object, addedAt: number): Resource => ({
  id: `${kind}-${addedAt}`,
  kind,
  ownership: "owned",
  title: kind,
  data: data as never,
  addedBy: { type: "agent" },
  addedAt,
});
const REPOSITORY = "dc://t1/sandbox/home/daytona/proj";
const resourcesOf = () => [
  resource("machine", { machine: "sandbox" }, 1),
  resource("repository", { machine: "sandbox", path: "/home/daytona/proj" }, 2),
];
const stored = () =>
  summaryOf({
    id: "t1",
    facts: {
      latestRun: null,
      pending: null,
      lastUserMessageAt: null,
      latestMessage: null,
      queued: 0,
      queueHeld: false,
      lastError: null,
      hasPlan: false,
      pullRequests: [],
      workplace: {
        machine: "sandbox",
        path: "/home/daytona/proj",
        resourceId: "repository-2",
        git: true,
        branch: "main",
      },
    },
  });

/** A gateway for the front's threads and the page's panels, counting what each asked. */
function world() {
  const summary = stored();
  /** The operations the front asked, in order. */
  const ops: string[] = [];
  /** What the panels asked. */
  const asked = { resources: 0, current: 0, gitStatus: 0 };
  const woken = new Map<string, number>();
  const files = [{ path: "a.txt", status: "modified" as const, letter: "M", added: 1, removed: 0 }];
  let events!: ReadableStreamDefaultController<Uint8Array>;
  const frame = (event: object) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
  const gateway = {
    user: { id: "u1" },
    call: async (path: string, init?: RequestInit) => {
      const op = decodeURIComponent(path.split("/").at(-1)!);
      ops.push(op);
      if (op === "events") {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              events = controller;
              controller.enqueue(
                frame({ type: "snapshot", state: { ...emptyState(), resources: resourcesOf() } }),
              );
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      const input = JSON.parse(String(init?.body ?? "{}")) as { archived?: boolean };
      if (op === "workspaces.list") return Response.json({ workspaces: [] });
      if (op === "threads.list")
        return Response.json({ threads: input.archived === true ? [] : [summary] });
      if (op === "threads.get") return Response.json(summary);
      return Response.json({ ok: true });
    },
  };
  const { viewer, threadEvents } = fromGateway(gateway);
  const call = async (op: string, input: Record<string, unknown>): Promise<unknown> => {
    woken.set(String(input.threadId), (woken.get(String(input.threadId)) ?? 0) + 1);
    if (op === "threads.state") {
      asked.resources++;
      return { resources: resourcesOf() };
    }
    if (op === "machines.current") {
      asked.current++;
      return { machine: { name: "sandbox" }, home: "/home/daytona" };
    }
    if (op === "git.status") {
      asked.gitStatus++;
      return { state: { missing: false, branch: "main", base: "main" }, files: [...files] };
    }
    throw new Error(`not asked for: ${op}`);
  };
  const panels = createPanels({ call, statusOf: () => undefined });
  const send = (event: object) => events.enqueue(frame(event));
  return { viewer, threadEvents, ops, asked, woken, files, panels, send };
}
const counts = (seen: RepositoryStatus[]) => seen.map((status) => status.files.length);

describe("the open thread's repository, heard by the front", () => {
  it("is looked at when a tool call ends on the thread's own stream: nothing else asks the thread what it works on", async () => {
    const { viewer, threadEvents, ops, asked, files, panels, send } = world();
    const threads = createPersonHubs({
      pollMs: 600_000,
      lingerMs: 0,
      looks: panels.looks,
      threadEvents,
    });
    const said: unknown[] = [];
    const reading = threads
      .views(viewer)
      .follow("t1", (thread) => thread.state !== undefined && void said.push(thread));
    await vi.waitFor(() => expect(said.length).toBeGreaterThan(0));
    const open: RepositoryStatus[] = [];
    const stop = panels.repository.follow(REPOSITORY, "thread", (status) => void open.push(status));
    await vi.waitFor(() => expect(counts(open)).toEqual([1]));
    files.push({ path: "b.txt", status: "modified", letter: "M", added: 2, removed: 0 });
    send({ type: "tool", toolCallId: "call_1", status: "done" });
    await vi.waitFor(() => expect(counts(open)).toEqual([1, 2]));
    // Two looks, and the place was read from what the page's own stream holds.
    expect(asked).toEqual({ resources: 0, current: 0, gitStatus: 2 });
    expect(ops.filter((op) => op === "threads.state")).toEqual([]);
    stop();
    reading();
  });
});

describe("an open thread's page, left open", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => void vi.useRealTimers());

  it("asks the thread nothing in five minutes of nothing, and hears on the thread's own stream that a preview was tracked or a panel pinned", async () => {
    const { viewer, threadEvents, ops, asked, woken, panels, send } = world();
    const threads = createPersonHubs({
      pollMs: 3_600_000,
      lingerMs: 0,
      looks: panels.looks,
      threadEvents,
    });
    type Beside = { previews: string | null; panels: string };
    type Told = { state?: Pick<ThreadState, "resources" | "panels"> };
    const said: Told[] = [];
    /** What the thread last said is beside it, as its page reads it. */
    const beside = () =>
      said
        .flatMap((one): Beside[] => (one.state === undefined ? [] : [besideOf(one.state)]))
        .at(-1);

    // The page opens: the thread's stream, and the state of its repository as the header follows it.
    const reading = threads
      .views(viewer)
      .follow(
        "t1",
        (thread) => thread.state !== undefined && void said.push({ state: thread.state }),
      );
    await vi.waitFor(() => expect(said.length).toBeGreaterThan(0));
    const open: RepositoryStatus[] = [];
    const stop = panels.repository.follow(REPOSITORY, "thread", (status) => void open.push(status));
    await vi.waitFor(() => expect(counts(open)).toEqual([1]));
    // The snapshot says there is no preview and no panel, so the page asks for neither.
    const first = beside()!;
    expect(first).toEqual({ previews: null, panels: "" });

    // Five minutes with nothing happening: the thread is asked nothing, by anybody.
    const began = { ops: [...ops], asked: { ...asked }, woken: woken.get("t1"), said: said.length };
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(ops).toEqual(began.ops);
    expect(asked).toEqual(began.asked);
    expect(woken.get("t1")).toBe(began.woken);
    expect(said).toHaveLength(began.said);

    // The agent tracks a preview. The stream says so, and the page asks the gateway for the
    // previews because of it (`pages.previews`).
    send({
      type: "resources",
      resources: [...resourcesOf(), resource("preview", { machine: "sandbox", port: 3000 }, 3)],
    });
    await vi.waitFor(() => expect(beside()!.previews).toEqual(expect.any(String)));
    expect(beside()!.panels).toBe(first.panels);
    expect(asked.resources).toBe(0);

    // The agent pins a page, rewrites it, and somebody closes it: the mark moves each time.
    const panel = (updatedAt: number) => ({
      id: "chart",
      title: "Chart",
      bytes: 10,
      openedAt: 5,
      updatedAt,
      by: { type: "agent", toolCallId: "call_1" },
    });
    const marks = [beside()!.panels];
    for (const now of [[panel(5)], [panel(6)], []]) {
      send({ type: "panels", panels: now });
      await vi.waitFor(() => expect(beside()!.panels).not.toBe(marks.at(-1)));
      marks.push(beside()!.panels);
    }
    // Closed, the panels are what they were at first, and so is their mark.
    expect(new Set(marks).size).toBe(3);
    expect(marks.at(-1)).toBe(first.panels);

    // And then nothing again: five more minutes ask the thread nothing.
    await vi.advanceTimersByTimeAsync(1_000);
    const rested = { ops: [...ops], asked: { ...asked } };
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(ops).toEqual(rested.ops);
    expect(asked).toEqual(rested.asked);
    stop();
    reading();
  });
});
