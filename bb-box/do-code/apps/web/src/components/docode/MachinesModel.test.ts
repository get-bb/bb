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
      threadComputerOf({ reads: false, tracked: null, current: server, me: "ada", members }),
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

  it("says there is none only where the backend says so", () => {
    expect(
      threadComputerOf({ reads: false, tracked: null, current: null, me: "ada", members }),
    ).toBe("none");
    // Not answered yet, or refused: nothing is said rather than something false.
    expect(
      threadComputerOf({ reads: false, tracked: null, current: undefined, me: "ada", members }),
    ).toBeNull();
  });

  it("gives a reader the name alone where the thread tracked it, and nothing otherwise", () => {
    expect(
      threadComputerOf({ reads: true, tracked: "server", current: undefined, me: "bea", members }),
    ).toEqual({ name: "server", detail: null });
    expect(
      threadComputerOf({ reads: true, tracked: null, current: undefined, me: "bea", members }),
    ).toBeNull();
  });
});

describe("a thread's card, for whoever reads it", () => {
  it("is not drawn for a reader of a thread with no worktree: there is nothing she may know", async () => {
    const { threadCardIsEmpty } = await import("./MachinesModel");
    expect(threadCardIsEmpty({ reads: true, worktreePath: null })).toBe(true);
    expect(threadCardIsEmpty({ reads: true, worktreePath: undefined })).toBe(true);
    // Her card on a worktree thread names its computer, repository and folder.
    expect(threadCardIsEmpty({ reads: true, worktreePath: "/w/server/repo" })).toBe(false);
    // Its creator's card says where it works, or that it has no machine yet.
    expect(threadCardIsEmpty({ reads: false, worktreePath: null })).toBe(false);
  });
});
