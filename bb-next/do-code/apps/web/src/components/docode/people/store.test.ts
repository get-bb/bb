import { describe, expect, it } from "vite-plus/test";
import { accessOf, inSidebar, notifiesOf, pictureOf, type PeopleState, type PeopleThread } from "./store";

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
const viewer = (role: "owner" | "collaborator" | "watcher" | null, inboxAt: number | null) => ({ role, inboxAt, pinnedAt: null, settledAt: null });
const people = (filter = "all"): PeopleState => ({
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
      thread("watched", { viewer: viewer("watcher", 1) }),
      thread("open", { viewer: viewer(null, null) }),
      thread("open-child", { parentId: "open", viewer: viewer(null, null) }),
      thread("quay", { workspaceId: "other", ownerId: "ben", viewer: viewer("owner", 1) }),
    ].map((item) => [item.id, item]),
  ),
  presence: new Map(),
  home: { workspaceId: null, private: false },
  draftHomes: new Map(),
  filter,
});

describe("what a person is told of a thread", () => {
  it("is everything of their own and of one they write in, only a finished run of one they watch, and nothing of one merely open", () => {
    const state = people();
    expect(notifiesOf(state, "personal-thread")).toBe("all");
    expect(notifiesOf(state, "mine")).toBe("all");
    expect(notifiesOf(state, "shared")).toBe("all");
    expect(notifiesOf(state, "watched")).toBe("completion");
    expect(notifiesOf(state, "open")).toBe("none");
    expect(accessOf(state, "watched")).toBe("read");
  });
});

describe("which threads of the shell the sidebar lists", () => {
  it("leaves out a teammate's thread that is only open here, and its children, from rows and counts", () => {
    const state = people();
    const listed = ["personal-thread", "mine", "shared", "watched", "open", "open-child", "quay"].filter((id) => inSidebar(state, id));
    expect(listed).toEqual(["personal-thread", "mine", "shared", "watched", "quay"]);
  });
  it("filters by workspace: personal is what no team lists, a team is its own, and a team since left filters nothing", () => {
    expect(["personal-thread", "mine", "watched", "quay"].filter((id) => inSidebar(people("personal"), id))).toEqual(["personal-thread"]);
    expect(["personal-thread", "mine", "watched", "open", "quay"].filter((id) => inSidebar(people("team"), id))).toEqual(["mine", "watched"]);
    expect(["personal-thread", "mine", "quay"].filter((id) => inSidebar(people("other"), id))).toEqual(["quay"]);
    expect(["personal-thread", "mine", "quay"].filter((id) => inSidebar(people("gone"), id))).toEqual(["personal-thread", "mine", "quay"]);
  });
});

describe("pictureOf", () => {
  it("finds a person's picture in any workspace they share, else none", () => {
    const member = (id: string, image: string | null) => ({ id, name: id, email: "", role: "member", image });
    const workspaces = [
      { id: "own", name: "Ben", kind: "personal" as const, role: "owner", members: [member("ben", null)] },
      { id: "team", name: "Harbor", kind: "team" as const, role: "member", members: [member("ben", null), member("ada", "/a.webp")] },
    ];
    expect(pictureOf({ workspaces }, "ada")).toBe("/a.webp");
    expect(pictureOf({ workspaces }, "ben")).toBeNull();
    expect(pictureOf({ workspaces }, "nobody")).toBeNull();
  });
});
