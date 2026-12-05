// A thread's panels in the page: where it works, its files, its repository's state, its
// terminals. Each is the gateway's operations, called as the person; these say what is asked and
// when, with a gateway that answers from what the test says and counts what it was asked.
import type { Resource, ThreadSummary } from "@bb-box/agents-protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPanels,
  FileReadError,
  NOT_REPOSITORY,
  within,
  type Known,
  type RepositoryStatus,
} from "../src/panels/index.ts";

const resource = (kind: string, data: object, addedAt: number): Resource => ({
  id: `${kind}-${addedAt}`,
  kind,
  ownership: "owned",
  title: kind,
  data: data as never,
  addedBy: { type: "agent" },
  addedAt,
});
const HOME = "dc://t1/sandbox/~";
const REPOSITORY = "dc://t1/sandbox/home/daytona/proj";
const resourcesOf = () => [
  resource("machine", { machine: "sandbox" }, 1),
  resource("repository", { machine: "sandbox", path: "/home/daytona/proj" }, 2),
];
/** A thread's summary as the page's rows hold it, working in a repository on `main`. */
const stored = (
  id: string,
  patch: Partial<ThreadSummary> = {},
): ThreadSummary =>
  ({
    id,
    archivedAt: null,
    settledAt: null,
    facts: {
      workplace: {
        machine: "sandbox",
        path: "/home/daytona/proj",
        resourceId: "repository-2",
        git: true,
        branch: "main",
      },
    },
    ...patch,
  }) as ThreadSummary;

/** A gateway that answers the panels' operations, and counts what it was asked of each thread. */
function world(
  options: {
    known?: (threadId: string) => Known;
    resources?: () => Resource[];
    standing?: { machine: string | null; home: string | null };
  } = {},
) {
  const asked = {
    resources: 0,
    current: 0,
    gitStatus: 0,
    listDir: [] as string[],
  };
  /** The threads that were asked anything, with how often: a call wakes a thread's object. */
  const woken = new Map<string, number>();
  /** Whether each look said it may start the machine. */
  const wakes: Array<boolean | undefined> = [];
  const machine = { stopped: false, gone: null as string | null };
  const files = [
    {
      path: "a.txt",
      status: "modified" as const,
      letter: "M",
      added: 1,
      removed: 0,
    },
  ];
  const typed: string[] = [];
  const standing = options.standing ?? {
    machine: "sandbox",
    home: "/home/daytona",
  };
  const call = async (
    op: string,
    input: Record<string, unknown>,
  ): Promise<unknown> => {
    const threadId = String(input.threadId);
    woken.set(threadId, (woken.get(threadId) ?? 0) + 1);
    switch (op) {
      case "threads.state":
        asked.resources++;
        return { resources: (options.resources ?? resourcesOf)() };
      case "machines.current":
        asked.current++;
        return {
          machine:
            standing.machine === null ? null : { name: standing.machine },
          home: standing.home,
        };
      case "machines.listDir":
        asked.listDir.push(String(input.path));
        return {
          entries: [
            { name: "a.txt", kind: "file", size: 1, mtimeMs: 0 },
            { name: ".git", kind: "directory", size: 0, mtimeMs: 0 },
            { name: "src", kind: "directory", size: 0, mtimeMs: 0 },
          ],
          truncated: false,
        };
      case "machines.readFile":
        return String(input.path).endsWith("a.txt")
          ? { text: "one\n", size: 4 }
          : { text: null, binary: String(input.path).endsWith(".png") };
      case "git.status":
        asked.gitStatus++;
        wakes.push(input.wake as boolean | undefined);
        if (machine.stopped) throw new Error("sandbox is stopped");
        if (machine.gone !== null) {
          throw Object.assign(new Error(machine.gone), { code: "Unavailable" });
        }
        return {
          state: { missing: false, branch: "main", base: "main", dirty: true },
          files: [...files],
        };
      case "machines.terminalWrite":
        typed.push(String(input.data));
        return {};
      default:
        throw new Error(`not asked for: ${op}`);
    }
  };
  const panels = createPanels({ call, statusOf: () => undefined });
  if (options.known !== undefined) panels.looks.provide(options.known);
  const follow = (key: string, follower: "thread" | "panel") => {
    const seen: RepositoryStatus[] = [];
    const stop = panels.repository.follow(
      key,
      follower,
      (status) => void seen.push(status),
    );
    return { seen, stop };
  };
  return { asked, woken, wakes, machine, files, typed, panels, follow };
}
const counts = (seen: RepositoryStatus[]) =>
  seen.map((status) => status.files.length);

describe("the home of a thread's machine, for the panels", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => void vi.useRealTimers());

  const homeWorld = (standing: {
    machine: string | null;
    home: string | null;
  }) => {
    const made = world({
      standing,
      resources: () => [resource("machine", { machine: "sandbox" }, 1)],
    });
    return { ...made, list: () => made.panels.files.list(HOME) };
  };

  it("is asked of the thread once, however often the place is looked up", async () => {
    const { asked, list } = homeWorld({
      machine: "sandbox",
      home: "/home/daytona",
    });
    expect(await list()).toEqual({
      entries: [
        { path: "src", kind: "directory" },
        { path: "a.txt", kind: "file" },
      ],
      truncated: false,
    });
    // The place itself is remembered for two seconds; past that it is looked up again.
    for (let again = 0; again < 5; again++) {
      vi.advanceTimersByTime(2_500);
      await list();
    }
    expect(asked.listDir).toEqual(Array(6).fill("/home/daytona"));
    // Who may read the thread, and where it works, is asked every time; the home is not.
    expect(asked.resources).toBe(6);
    expect(asked.current).toBe(1);
    // It is asked again after a minute: a machine deleted and made again may live elsewhere.
    vi.advanceTimersByTime(60_000);
    await list();
    expect(asked.current).toBe(2);
  });

  it("is not remembered while there is none, or when the thread stands on another machine", async () => {
    const nowhere = homeWorld({ machine: null, home: null });
    await expect(nowhere.list()).rejects.toThrow();
    vi.advanceTimersByTime(2_500);
    await expect(nowhere.list()).rejects.toThrow();
    expect(nowhere.asked.current).toBe(2);

    const elsewhere = homeWorld({ machine: "laptop", home: "/Users/ada" });
    await elsewhere.list();
    vi.advanceTimersByTime(2_500);
    await elsewhere.list();
    expect(elsewhere.asked.current).toBe(2);
  });
});

describe("a thread's files", () => {
  it("are listed folders first, without .git, and read by a path from the place's root", async () => {
    const { panels, asked } = world();
    expect(
      (await panels.files.list(REPOSITORY, "src")).entries.map(
        (entry) => entry.path,
      ),
    ).toEqual(["src/src", "src/a.txt"]);
    expect(asked.listDir).toEqual(["/home/daytona/proj/src"]);
    expect(await panels.files.read(REPOSITORY, "a.txt")).toEqual({
      path: "a.txt",
      text: "one\n",
      size: 4,
    });
    expect(
      await panels.files.read(REPOSITORY, "/home/daytona/proj/a.txt"),
    ).toEqual({
      path: "a.txt",
      text: "one\n",
      size: 4,
    });
  });

  it("say why a file cannot be shown", async () => {
    const { panels } = world();
    const reason = (path: string) =>
      panels.files
        .read(REPOSITORY, path)
        .catch((error: FileReadError) => error.reason);
    expect(await reason("../secret")).toBe("outside");
    expect(await reason("/etc/passwd")).toBe("outside");
    expect(await reason("logo.png")).toBe("binary");
    // Not text and not binary, and listing it works: a folder.
    expect(await reason("src")).toBe("folder");
  });

  it("are found by name; a place that is not the thread's finds nothing", async () => {
    const { panels } = world();
    expect(await panels.files.search(REPOSITORY, "", 1)).toEqual({
      entries: [{ path: "a.txt", kind: "file" }],
      truncated: true,
    });
    expect(
      await panels.files.search("dc://t1/sandbox/elsewhere", "a", 10),
    ).toEqual({
      entries: [],
      truncated: false,
    });
  });

  it("never climb out of where the thread works", () => {
    expect(within("/home/u/proj", "src/app.ts")).toBe(
      "/home/u/proj/src/app.ts",
    );
    expect(within("/home/u/proj", "")).toBe("/home/u/proj");
    expect(within("/home/u/proj", "../other")).toBeUndefined();
  });
});

describe("the open thread's repository", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => void vi.useRealTimers());

  it("is looked at once for several things that happen together, and never by the clock", async () => {
    const { asked, panels, follow } = world();
    const open = follow(REPOSITORY, "thread");
    await vi.advanceTimersByTimeAsync(100);
    expect(asked.gitStatus).toBe(1);
    expect(open.seen).toEqual([
      {
        repository: true,
        branch: "main",
        base: "main",
        files: [{ path: "a.txt", added: 1, removed: 0 }],
        added: 1,
        removed: 0,
      },
    ]);
    for (let at = 0; at < 3; at++) panels.looks.tell("t1", "work");
    await vi.advanceTimersByTimeAsync(100);
    panels.looks.tell("t1", "work");
    await vi.advanceTimersByTimeAsync(600_000);
    expect(asked.gitStatus).toBe(2);
    open.stop();
  });

  it("is looked at once a terminal that was typed into has gone quiet", async () => {
    const { asked, files, typed, panels, follow } = world();
    const open = follow(REPOSITORY, "thread");
    await vi.advanceTimersByTimeAsync(100);
    for (const key of ["l", "s", "\r"]) {
      await panels.terminals.write({ threadId: "t1", terminalId: "term" }, key);
      await vi.advanceTimersByTimeAsync(400);
    }
    expect(typed.join("")).toBe("ls\r");
    // Still being typed into a moment ago: not looked at yet.
    expect(asked.gitStatus).toBe(1);
    files.push({
      path: "b.txt",
      status: "modified",
      letter: "M",
      added: 2,
      removed: 0,
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(asked.gitStatus).toBe(2);
    expect(counts(open.seen)).toEqual([1, 2]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(asked.gitStatus).toBe(2);
    open.stop();
  });

  it("is not looked at once the thread is settled or archived, whatever happens and however long a panel is open", async () => {
    for (const patch of [
      { archivedAt: 5 },
      { settledAt: 5 },
    ] as Partial<ThreadSummary>[]) {
      const { asked, woken, panels, follow } = world({
        known: (threadId) => ({ summary: stored(threadId, patch) }),
      });
      const followers = [
        follow(REPOSITORY, "thread"),
        follow(REPOSITORY, "panel"),
      ];
      await vi.advanceTimersByTimeAsync(300_000);
      panels.looks.tell("t1", "work");
      await vi.advanceTimersByTimeAsync(300_000);
      // What the thread's summary says: a repository, on its branch.
      for (const follower of followers)
        expect(
          follower.seen.map((status) => [status.repository, status.branch]),
        ).toEqual([[true, "main"]]);
      expect(asked).toEqual({
        resources: 0,
        current: 0,
        gitStatus: 0,
        listDir: [],
      });
      expect(woken.size).toBe(0);
      for (const follower of followers) follower.stop();
    }
  });

  it("says in the backend's words when the thread can no longer use its computer, beside what was last seen, until it can again", async () => {
    const { machine, panels, follow } = world();
    const open = follow(REPOSITORY, "thread");
    await vi.advanceTimersByTimeAsync(100);
    const words =
      'This thread can no longer use "sandbox": it was removed, or is no longer shared.';
    machine.gone = words;
    panels.looks.tell("t1", "work");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(
      open.seen.map((status) => [status.files.length, status.unavailable]),
    ).toEqual([
      [1, undefined],
      [1, words],
    ]);
    machine.gone = null;
    panels.looks.tell("t1", "work");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(open.seen.at(-1)?.unavailable).toBeUndefined();
    expect(open.seen.at(-1)?.repository).toBe(true);
    open.stop();
  });

  it("is read from what the page holds of an open thread: the thread is not asked what it works on", async () => {
    const { asked, follow } = world({
      known: () => ({ state: { resources: resourcesOf() } as never }),
    });
    const open = follow(REPOSITORY, "thread");
    await vi.advanceTimersByTimeAsync(100);
    expect(counts(open.seen)).toEqual([1]);
    expect(asked).toEqual({
      resources: 0,
      current: 0,
      gitStatus: 1,
      listDir: [],
    });
    open.stop();
  });
});

describe("a repository the page does not hold yet", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => void vi.useRealTimers());

  it("is not said to be no repository: it is looked at again once the page holds where the thread works", async () => {
    // The thread's row already says it works in the repository (the card follows that place),
    // while the open thread's state, which the page reads where it works from, still has only
    // its computer: the tool call that tracked the repository is not in it yet.
    let resources = [resourcesOf()[0]!];
    const { asked, follow } = world({
      known: (threadId) => ({
        summary: stored(threadId),
        state: { resources } as never,
      }),
    });
    const open = follow(REPOSITORY, "thread");
    await vi.advanceTimersByTimeAsync(100);
    // Meanwhile what the row says stands: a repository, on its branch.
    expect(
      open.seen.map((status) => [status.repository, status.branch]),
    ).toEqual([[true, "main"]]);
    // The state catches up, and nothing is told of it (the run had already ended).
    resources = resourcesOf();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(
      open.seen.map((status) => [status.repository, status.files.length]),
    ).toEqual([
      [true, 0],
      [true, 1],
    ]);
    // Once it is held, nothing looks by the clock.
    await vi.advanceTimersByTimeAsync(600_000);
    expect(asked.gitStatus).toBe(1);
    open.stop();
  });
});

describe("an open Diff panel", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => void vi.useRealTimers());

  it("looks every ten seconds while it is followed, and says only what changed", async () => {
    const { asked, files, follow } = world();
    const { seen, stop } = follow(REPOSITORY, "panel");
    await vi.advanceTimersByTimeAsync(100);
    expect(seen.map((status) => status.repository)).toEqual([true]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(asked.gitStatus).toBe(4);
    expect(seen).toHaveLength(1);
    files.push({
      path: "b.txt",
      status: "modified",
      letter: "M",
      added: 2,
      removed: 0,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(counts(seen)).toEqual([1, 2]);
    stop();
  });

  it("never starts a machine to look at it, and says nothing new while it cannot be looked at", async () => {
    const { files, wakes, machine, panels, follow } = world();
    const { seen, stop } = follow(REPOSITORY, "panel");
    await vi.advanceTimersByTimeAsync(10_100);
    // Every look says it is nobody's use of the machine.
    expect(wakes).toEqual([false, false]);
    // The sandbox is stopped as idle: the next look fails, what was last seen stands, and
    // nothing looks at a stopped machine again for as long as nothing happens in the thread.
    machine.stopped = true;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(wakes.length).toBe(3);
    expect(counts(seen)).toEqual([1]);
    // Started again by someone's use of it (a tool call ran there), with something changed.
    machine.stopped = false;
    files.push({
      path: "b.txt",
      status: "modified",
      letter: "M",
      added: 2,
      removed: 0,
    });
    panels.looks.tell("t1", "work");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(counts(seen)).toEqual([1, 2]);
    // And it is looked at by the clock again.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(wakes.length).toBe(6);
    expect(wakes.every((wake) => wake === false)).toBe(true);
    stop();
  });

  it("stops looking when the one who followed has stopped, though nothing had changed", async () => {
    const { asked, follow } = world();
    const { stop } = follow(REPOSITORY, "panel");
    await vi.advanceTimersByTimeAsync(20_100);
    expect(asked.gitStatus).toBe(3);
    stop();
    const then = { ...asked };
    await vi.advanceTimersByTimeAsync(120_000);
    expect(asked).toEqual(then);
  });

  it("says once that a machine's home is no repository, and asks the thread nothing", async () => {
    const { asked, follow } = world();
    const { seen, stop } = follow(HOME, "panel");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(seen).toEqual([NOT_REPOSITORY]);
    expect(asked).toEqual({
      resources: 0,
      current: 0,
      gitStatus: 0,
      listDir: [],
    });
    stop();
  });
});

describe("a thread's terminals", () => {
  /** A machine with one terminal whose output the test writes. */
  function machine() {
    const asked: Array<[string, Record<string, unknown>]> = [];
    let printed = "";
    let exit: { code: number | null; signal: string | null } | null = null;
    let waiting: (() => void) | undefined;
    const terminal = () => ({
      terminalId: "term-1",
      machine: "sandbox",
      cols: 80,
      rows: 24,
      cwd: "/home/daytona",
      next: printed.length,
      exit,
      startedAt: 1,
    });
    const call = async (
      op: string,
      input: Record<string, unknown>,
    ): Promise<unknown> => {
      asked.push([op, input]);
      switch (op) {
        case "threads.state":
          return { resources: resourcesOf() };
        case "machines.terminalOpen":
          return terminal();
        case "machines.terminalList":
          return { terminals: [terminal()] };
        case "machines.terminalRead": {
          const after = Number(input.after);
          if (
            after >= printed.length &&
            exit === null &&
            Number(input.waitMs) > 0
          ) {
            await new Promise<void>((resolve) => (waiting = resolve));
          }
          const data = btoa(printed.slice(after));
          return {
            offset: after,
            data,
            next: printed.length,
            exit: printed.length > after ? null : exit,
            cols: 80,
            rows: 24,
          };
        }
        default:
          return {};
      }
    };
    const print = (text: string) => {
      printed += text;
      waiting?.();
    };
    const end = (code: number) => {
      exit = { code, signal: null };
      waiting?.();
    };
    return {
      asked,
      call,
      print,
      end,
      ops: (name: string) =>
        asked.filter(([op]) => op === name).map(([, input]) => input),
    };
  }
  const text = (screen: {
    output: { chunks: ReadonlyArray<{ data: string }> };
  }) => screen.output.chunks.map((chunk) => chunk.data).join("");

  it("shows the scroll-back, then what is printed, then that it ended; attaching again replays it", async () => {
    const box = machine();
    const panels = createPanels({ call: box.call, statusOf: () => undefined });
    box.print("$ ");
    const screens: Array<ReturnType<typeof text>> = [];
    const statuses: string[] = [];
    const stop = panels.terminals.attach(
      {
        threadId: "t1",
        terminalId: "term-1",
        cwd: REPOSITORY,
        cols: 100,
        rows: 30,
      },
      (screen) => {
        screens.push(text(screen));
        statuses.push(screen.status);
      },
    );
    await vi.waitFor(() => expect(screens.at(-1)).toBe("$ "));
    // Opened where the thread works, at the page's size, and told it.
    expect(box.ops("machines.terminalOpen")).toEqual([
      expect.objectContaining({
        terminalId: "term-1",
        machine: "sandbox",
        cwd: "/home/daytona/proj",
        cols: 100,
        rows: 30,
      }),
    ]);
    expect(box.ops("machines.terminalResize")).toEqual([
      expect.objectContaining({ cols: 100, rows: 30 }),
    ]);
    expect(panels.terminals.known()).toEqual([
      expect.objectContaining({
        threadId: "t1",
        terminalId: "term-1",
        cwd: REPOSITORY,
        status: "running",
      }),
    ]);
    box.print("hello\r\n");
    await vi.waitFor(() => expect(screens.at(-1)).toBe("$ hello\r\n"));
    box.end(0);
    await vi.waitFor(() => expect(statuses.at(-1)).toBe("exited"));
    expect(panels.terminals.known()[0]).toMatchObject({
      status: "exited",
      exitCode: 0,
    });
    stop();

    // A reload: the same terminal, its scroll-back again.
    const again: string[] = [];
    const stopAgain = panels.terminals.attach(
      { threadId: "t1", terminalId: "term-1" },
      (screen) => void again.push(text(screen)),
      { observe: true },
    );
    await vi.waitFor(() => expect(again.at(-1)).toBe("$ hello\r\n"));
    expect(box.ops("machines.terminalList")).toHaveLength(1);
    stopAgain();
  });

  it("types in the order typed, and forgets a terminal it closed", async () => {
    const box = machine();
    const panels = createPanels({ call: box.call, statusOf: () => undefined });
    const target = { threadId: "t1", terminalId: "term-1" };
    await panels.terminals.open({ ...target, cwd: REPOSITORY });
    await Promise.all(
      ["e", "c", "h", "o"].map((key) => panels.terminals.write(target, key)),
    );
    expect(
      box
        .ops("machines.terminalWrite")
        .map((input) => input.data)
        .join(""),
    ).toBe("echo");
    await panels.terminals.close(target);
    expect(box.ops("machines.terminalClose")).toHaveLength(1);
    expect(panels.terminals.known()).toEqual([]);
  });
});
