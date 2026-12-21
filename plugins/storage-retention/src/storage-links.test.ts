import { describe, expect, it, vi } from "vitest";
import { buildThreadLinks, createLinkedThreadLookup } from "./storage-links.js";

describe("storage report links", () => {
  it("finds all matching environments across path aliases and excludes invalid paths", () => {
    const paths = [
      "C:\\src\\Repo",
      "c:/src/repo/",
      "relative",
      "/home/me/Repo",
    ];
    const links = buildThreadLinks(paths, [
      { id: "a", path: "c:/Src/Repo" },
      { id: "b", path: "C:/src/repo/." },
      { id: "c", path: "relative" },
      { id: "d", path: null },
      { id: "e", path: "/home/me/repo" },
    ]);
    expect([...links.values()].map((link) => [...link.environmentIds])).toEqual(
      [["a", "b"], ["a", "b"], [], []],
    );
  });

  it("matches the same environments for a single checkout and a batch", () => {
    const path = "c:/src/Repo/";
    const environments = [
      { id: "a", path: "C:/src/repo" },
      { id: "b", path: "c:/Src/repo/." },
      { id: "other", path: "c:/src/repo/subdir" },
      { id: "missing", path: null },
    ];
    const single = buildThreadLinks([path], environments).get(path);
    const batch = buildThreadLinks([path, "/other"], environments).get(path);
    expect(single).toEqual({
      environmentIds: new Set(["a", "b"]),
      threadId: null,
    });
    expect(single).toEqual(batch);
  });

  it("resolves a direct thread without scanning unrelated environments", () => {
    const path = "/worktrees/thr_abc-1/bb";
    const links = buildThreadLinks([path], []);
    const thread = {
      id: "thr_abc",
      environmentId: "unrelated",
      createdAt: 1,
      archivedAt: null,
      title: null,
      titleFallback: "checkout",
    };
    const threads = [thread];
    const scan = vi.spyOn(threads, "filter");
    const lookup = createLinkedThreadLookup(
      links,
      threads,
      new Map([[thread.id, thread]]),
    );
    expect(lookup(path)).toEqual([
      { threadId: thread.id, title: "checkout", archived: false },
    ]);
    expect(scan).not.toHaveBeenCalled();
  });

  it("sorts by creation and ID and does not count a direct link twice", () => {
    const path = "/worktrees/thr_abc-1/bb";
    const links = buildThreadLinks([path], [{ id: "env", path }]);
    const link = links.get(path)!;
    expect(link.threadId).toBe("thr_abc");
    const rows = ["thr_abc", "thr_z", "thr_y", "thr_other"].map(
      (id, index) => ({
        id,
        environmentId: index === 3 ? null : "env",
        createdAt: index === 0 ? 2 : 1,
        archivedAt: index === 0 ? 1 : null,
        title: null,
        titleFallback: null,
      }),
    );
    const other = "/worktrees/thr_other-1/bb";
    const batch = new Map(links);
    batch.set(other, { ...link, threadId: "thr_other" });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const singleLookup = createLinkedThreadLookup(links, rows, byId);
    const batchLookup = createLinkedThreadLookup(batch, rows, byId);
    expect(singleLookup(path)).toEqual(batchLookup(path));
    expect(batchLookup(path).map((row) => row.threadId)).toEqual([
      "thr_abc",
      "thr_z",
      "thr_y",
    ]);
    expect(batchLookup(other).map((row) => row.threadId)).toEqual([
      "thr_abc",
      "thr_z",
      "thr_y",
      "thr_other",
    ]);
  });
});
