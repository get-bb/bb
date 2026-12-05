import { describe, expect, it } from "vite-plus/test";

const OWN = {
  provision: "enrolled",
  lifecycle: "external",
  state: "lived-in",
  transport: "link",
} as const;

describe("the computer a thread's card names", async () => {
  const { threadComputerOf } = await import("./MachinesModel");
  type Machine = import("./MachinesModel").Machine;
  const members = [
    { id: "ada", name: "Ada" },
    { id: "bea", name: "Bea" },
  ];
  const server: Machine = {
    id: "machines:m1",
    name: "server",
    connector: "machines",
    traits: OWN,
    owner: "user:ada",
    ownerId: "ada",
    readOnly: false,
    shared: false,
    createdAt: 1,
  };

  it("names its creator's computer, whose it is and what the thread can do there, where nothing was tracked", () => {
    expect(
      threadComputerOf({
        reads: false,
        tracked: null,
        current: server,
        me: "ada",
        members,
      }),
    ).toEqual({
      name: "server",
      detail: "Your computer. Runs commands and changes files.",
    });
    expect(
      threadComputerOf({
        reads: false,
        tracked: null,
        current: { ...server, name: "ada-laptop", readOnly: true },
        me: "bea",
        members,
      }),
    ).toEqual({
      name: "ada-laptop",
      detail: "Ada's computer. Read-only: reads files, runs nothing.",
    });
  });

  it("says the server's own computer, turned off on this server, runs nothing, and where to connect one", () => {
    expect(
      threadComputerOf({
        reads: false,
        tracked: null,
        current: {
          ...server,
          online: false,
          off: "server is the computer bb box runs on, and this server is set to run no commands there (BB_MACHINES_SERVER_COMPUTER=0).",
        },
        me: "ada",
        members,
      }),
    ).toEqual({
      name: "server",
      detail:
        "Your computer. Turned off on this server: nothing runs there. Connect a computer of your own in Machines.",
    });
  });

  it("says an offline computer is offline, and that nothing runs there until it is back", () => {
    expect(
      threadComputerOf({
        reads: false,
        tracked: null,
        current: { ...server, online: false },
        me: "ada",
        members,
      }),
    ).toEqual({
      name: "server",
      detail:
        "Your computer. Offline: nothing runs there until its program is running.",
    });
    expect(
      threadComputerOf({
        reads: false,
        tracked: null,
        current: { ...server, online: true },
        me: "ada",
        members,
      }),
    ).toEqual({
      name: "server",
      detail: "Your computer. Runs commands and changes files.",
    });
  });

  it("names a computer the thread can no longer use, says why, and that it does not move", () => {
    const lost = (
      reason: "removed" | "unshared",
      name: string | null = "lab2",
    ) =>
      threadComputerOf({
        reads: false,
        tracked: null,
        current: null,
        lost: { id: "machines:lab2", name, reason },
        me: "ada",
        members,
      });
    expect(lost("unshared")).toEqual({
      name: "lab2",
      detail:
        "lab2 is no longer shared with you, so nothing runs there. This thread does not move to another computer by itself.",
    });
    expect(lost("removed")).toEqual({
      name: "lab2",
      detail:
        "lab2 was removed, so nothing runs there. This thread does not move to another computer by itself.",
    });
    // Settled before the backend kept names: said without one.
    expect(lost("removed", null)).toEqual({
      name: "Its computer",
      detail:
        "Its computer was removed, so nothing runs there. This thread does not move to another computer by itself.",
    });
  });

  it("says there is none only where the backend says so", () => {
    expect(
      threadComputerOf({
        reads: false,
        tracked: null,
        current: null,
        me: "ada",
        members,
      }),
    ).toBe("none");
    // Not answered yet, or refused: nothing is said rather than something false.
    expect(
      threadComputerOf({
        reads: false,
        tracked: null,
        current: undefined,
        me: "ada",
        members,
      }),
    ).toBeNull();
  });

  it("gives a reader the name alone where the thread tracked it, and nothing otherwise", () => {
    expect(
      threadComputerOf({
        reads: true,
        tracked: "server",
        current: undefined,
        me: "bea",
        members,
      }),
    ).toEqual({ name: "server", detail: null });
    expect(
      threadComputerOf({
        reads: true,
        tracked: null,
        current: undefined,
        me: "bea",
        members,
      }),
    ).toBeNull();
  });
});

describe("a thread's card, for whoever reads it", () => {
  it("is not drawn for a reader of a thread with no worktree: there is nothing she may know", async () => {
    const { threadCardIsEmpty } = await import("./MachinesModel");
    expect(threadCardIsEmpty({ reads: true, worktreePath: null })).toBe(true);
    expect(threadCardIsEmpty({ reads: true, worktreePath: undefined })).toBe(
      true,
    );
    // Her card on a worktree thread names its computer, repository and folder.
    expect(
      threadCardIsEmpty({ reads: true, worktreePath: "/w/server/repo" }),
    ).toBe(false);
    // Its creator's card says where it works, or that it has no machine yet.
    expect(threadCardIsEmpty({ reads: false, worktreePath: null })).toBe(false);
  });
});

describe("what the new thread's picker says under a computer", async () => {
  const { computerNote } = await import("./MachinesModel");
  const members = [
    { id: "ada", name: "Ada" },
    { id: "bea", name: "Bea" },
  ];
  const own = { owner: "user:ada", ownerId: "ada", online: true };

  it("nothing for her own computer while it is online", () => {
    expect(computerNote(own, "ada", members)).toBeUndefined();
  });

  it("whose a shared computer is", () => {
    expect(
      computerNote(
        { ...own, owner: "user:bea", ownerId: "bea" },
        "ada",
        members,
      ),
    ).toBe("Bea's computer");
  });

  it("that an offline computer is offline, and nothing runs there until it is back", () => {
    // One line in a menu as narrow as a phone: short enough to be read whole.
    expect(computerNote({ ...own, online: false }, "ada", members)).toBe(
      "Offline: nothing runs until it is back",
    );
    expect(
      computerNote(
        { owner: "user:bea", ownerId: "bea", online: false },
        "ada",
        members,
      ),
    ).toBe("Bea's, offline: nothing runs until it is back");
  });
});
