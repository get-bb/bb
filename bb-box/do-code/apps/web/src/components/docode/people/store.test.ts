import { describe, expect, it } from "vite-plus/test";
import {
  accessOf,
  asksAsCreator,
  madeInThisTab,
  choosesAudience,
  creatorGone,
  knownCreator,
  notifiesOf,
  type PeopleState,
  type PeopleThread,
} from "./store";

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
const viewer = (role: "owner" | "watcher" | null, inboxAt: number | null) => ({
  role,
  inboxAt,
  pinnedAt: null,
  settledAt: null,
});
const people = (): PeopleState => ({
  ready: true,
  me: { id: "ben", name: "Ben" },
  owner: false,
  members: [
    { id: "ada", name: "Ada", email: "ada@example.com" },
    { id: "ben", name: "Ben", email: "ben@example.com" },
  ],
  threads: new Map(
    [
      thread("mine", { ownerId: "ben", viewer: viewer("owner", 1) }),
      thread("mine-child", {
        ownerId: "ben",
        parentId: "mine",
        viewer: viewer("owner", 1),
      }),
      thread("watched-shared", { viewer: viewer("watcher", 1) }),
      thread("left", { ownerId: "cy", viewer: viewer(null, null) }),
      thread("watched", { private: true, viewer: viewer("watcher", 1) }),
      thread("open", { private: true, viewer: viewer(null, null) }),
      thread("open-child", {
        private: true,
        parentId: "open",
        viewer: viewer(null, null),
      }),
      thread("teammates", { viewer: viewer(null, null) }),
    ].map((item) => [item.id, item]),
  ),
  presence: [],
  draftPrivate: new Map(),
});

describe("what a person is told of a thread", () => {
  it("is everything of their own, only a finished run of one they watch, and nothing of one merely open", () => {
    const state = people();
    expect(notifiesOf(state, "personal-thread")).toBe("all");
    expect(notifiesOf(state, "mine")).toBe("all");
    expect(notifiesOf(state, "watched")).toBe("completion");
    expect(notifiesOf(state, "watched-shared")).toBe("completion");
    expect(notifiesOf(state, "open")).toBe("none");
    expect(notifiesOf(state, "teammates")).toBe("none");
  });
});

describe("who writes in a thread", () => {
  it("is its creator alone: a teammate's thread, shared or private, is read", () => {
    const state = people();
    expect(accessOf(state, "mine")).toBe("write");
    for (const id of [
      "teammates",
      "watched-shared",
      "watched",
      "open",
      "open-child",
    ])
      expect(accessOf(state, id)).toBe("read");
  });

  it("is not known of a thread not listed, unless this tab made it, nor before the list is read", () => {
    const state = people();
    // Not listed: one made in another tab, or a teammate's the list has not caught up with.
    expect(accessOf(state, "made-elsewhere")).toBe("unknown");
    expect(accessOf({ ...state, ready: false }, "mine")).toBe("unknown");
    // One this tab made is the person's own from the start: no moment as a reader.
    madeInThisTab("made-here");
    expect(accessOf(state, "made-here")).toBe("write");
    expect(accessOf({ ...state, ready: false }, "made-here")).toBe("write");
  });

  it("is asked for what only a creator is given (repository, files, terminal) once known to write", () => {
    const state = people();
    expect(asksAsCreator(accessOf(state, "mine"))).toBe(true);
    // A reader is refused it; so would be a reader whose list has not caught up (422 in the
    // console), so it is not asked while whose the thread is is not known.
    expect(asksAsCreator(accessOf(state, "teammates"))).toBe(false);
    expect(asksAsCreator(accessOf(state, "made-elsewhere"))).toBe(false);
    expect(asksAsCreator(accessOf({ ...state, ready: false }, "mine"))).toBe(
      false,
    );
  });

  it("is told what only a creator is for a thread listed as theirs, never one not listed", () => {
    const state = people();
    expect(knownCreator(state, "mine")).toBe(true);
    // Not listed: one just made, or one made private as she looks at it, whoever made it.
    expect(knownCreator(state, "personal-thread")).toBe(false);
    for (const id of [
      "teammates",
      "watched-shared",
      "watched",
      "open",
      "open-child",
    ])
      expect(knownCreator(state, id)).toBe(false);
    expect(knownCreator({ ...state, ready: false }, "mine")).toBe(false);
  });

  it("knows a thread whose creator is no longer a member here", () => {
    const state = people();
    expect(creatorGone(state, state.threads.get("left"))).toBe(true);
    expect(creatorGone(state, state.threads.get("teammates"))).toBe(false);
    // Nobody read yet: not said to be gone.
    expect(
      creatorGone({ ...state, members: [] }, state.threads.get("left")),
    ).toBe(false);
  });

  it("chooses shared or private only on a thread of their own at the top of its tree", () => {
    const state = people();
    const chooses = (id: string) =>
      choosesAudience(state, state.threads.get(id)!);
    expect(
      ["mine", "mine-child", "teammates", "open-child"].map(chooses),
    ).toEqual([true, false, false, false]);
  });
});

describe("who sees a new thread", () => {
  it("is everyone unless its own draft says private: the next thread starts shared", async () => {
    const { peopleState, privateOfDraft, setDraftPrivate } =
      await import("./store");
    setDraftPrivate("draft-1", true);
    expect(privateOfDraft(peopleState(), "draft-1")).toBe(true);
    expect(privateOfDraft(peopleState(), "draft-2")).toBe(false);
  });
});
