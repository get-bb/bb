import { describe, expect, it } from "vite-plus/test";
import { accessOf, notifiesOf, type PeopleState, type PeopleThread } from "./store";

const thread = (id: string, patch: Partial<PeopleThread>): PeopleThread => ({
  id,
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
  owner: false,
  members: [],
  threads: new Map(
    [
      thread("mine", { ownerId: "ben", viewer: viewer("owner", 1) }),
      thread("shared", { viewer: viewer("collaborator", 1) }),
      thread("watched", { private: true, viewer: viewer("watcher", 1) }),
      thread("open", { private: true, viewer: viewer(null, null) }),
      thread("open-child", { private: true, parentId: "open", viewer: viewer(null, null) }),
      thread("teammates", { viewer: viewer(null, null) }),
    ].map((item) => [item.id, item]),
  ),
  presence: [],
  draftPrivate: new Map(),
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

describe("who sees a new thread", () => {
  it("is everyone unless its own draft says private: the next thread starts shared", async () => {
    const { peopleState, privateOfDraft, setDraftPrivate } = await import("./store");
    setDraftPrivate("draft-1", true);
    expect(privateOfDraft(peopleState(), "draft-1")).toBe(true);
    expect(privateOfDraft(peopleState(), "draft-2")).toBe(false);
  });
});
