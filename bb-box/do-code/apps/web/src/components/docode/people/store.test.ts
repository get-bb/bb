import { describe, expect, it } from "vite-plus/test";
import { accessOf, notifiesOf, pictureOf, type PeopleState, type PeopleThread } from "./store";

const thread = (id: string, patch: Partial<PeopleThread>): PeopleThread => ({
  id,
  workspaceId: "team",
  title: id,
  status: "idle",
  private: false,
  ownerId: "ada",
  settledAt: null,
  archivedAt: null,
  parentId: null,
  createdAt: 0,
  updatedAt: 0,
  ...patch,
});
const viewer = (role: "owner" | "collaborator" | "watcher" | null, inboxAt: number | null) => ({
  role,
  inboxAt,
  pinnedAt: null,
  settledAt: null,
});
const people = (): PeopleState => ({
  ready: true,
  me: { id: "ben", name: "Ben" },
  workspaces: [
    { id: "own", name: "Ben", kind: "personal", role: "owner", members: [] },
    { id: "team", name: "Harbor", kind: "team", role: "member", members: [] },
    { id: "other", name: "Quay", kind: "team", role: "member", members: [] },
  ],
  threads: new Map(
    [
      thread("mine", { ownerId: "ben", viewer: viewer("owner", 1) }),
      thread("shared", { viewer: viewer("collaborator", 1) }),
      thread("watched", { private: true, viewer: viewer("watcher", 1) }),
      thread("open", { private: true, viewer: viewer(null, null) }),
      thread("open-child", { private: true, parentId: "open", viewer: viewer(null, null) }),
      thread("teammates", { viewer: viewer(null, null) }),
      thread("quay", { workspaceId: "other", ownerId: "ben", viewer: viewer("owner", 1) }),
    ].map((item) => [item.id, item]),
  ),
  presence: new Map(),
  home: { workspaceId: null, private: false },
  draftHomes: new Map(),
});

describe("what a person is told of a thread", () => {
  it("is everything of their own and of one they write in, only a finished run of a private one they watch, and nothing of one merely open", () => {
    const state = people();
    expect(notifiesOf(state, "personal-thread")).toBe("all");
    expect(notifiesOf(state, "mine")).toBe("all");
    expect(notifiesOf(state, "shared")).toBe("all");
    expect(notifiesOf(state, "watched")).toBe("completion");
    expect(notifiesOf(state, "open")).toBe("none");
    expect(accessOf(state, "watched")).toBe("read");
  });

  it("writes in a teammate's shared thread: a thread that is not private is every member's", () => {
    const state = people();
    expect(accessOf(state, "teammates")).toBe("write");
    expect(notifiesOf(state, "teammates")).toBe("all");
  });
});

describe("pictureOf", () => {
  it("finds a person's picture in any workspace they share, else none", () => {
    const member = (id: string, image: string | null) => ({
      id,
      name: id,
      email: "",
      role: "member",
      image,
    });
    const workspaces = [
      {
        id: "own",
        name: "Ben",
        kind: "personal" as const,
        role: "owner",
        members: [member("ben", null)],
      },
      {
        id: "team",
        name: "Harbor",
        kind: "team" as const,
        role: "member",
        members: [member("ben", null), member("ada", "/a.webp")],
      },
    ];
    expect(pictureOf({ workspaces }, "ada")).toBe("/a.webp");
    expect(pictureOf({ workspaces }, "ben")).toBeNull();
    expect(pictureOf({ workspaces }, "nobody")).toBeNull();
  });
});

describe("where a new thread lives", () => {
  it("is private only for the draft it was chosen in: the next thread starts shared", async () => {
    const { homeOfDraft, peopleState, setDraftHome } = await import("./store");
    // (Once, it was saved as the person's own for every thread after: a call that a test with no
    // frame refuses, which is not what is looked at here.)
    await Promise.resolve(setDraftHome("draft-1", { workspaceId: "team", private: true })).catch(
      () => undefined,
    );
    expect(homeOfDraft(peopleState(), "draft-1")).toEqual({ workspaceId: "team", private: true });
    expect(homeOfDraft(peopleState(), "draft-2").private).toBe(false);
  });
});
