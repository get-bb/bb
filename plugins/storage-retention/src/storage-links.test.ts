import { describe, expect, it } from "vitest";
import { buildThreadLinks, indexLinkedThreads } from "./storage-links.js";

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
    const lookup = indexLinkedThreads(
      new Map(rows.map((row) => [row.id, row])),
    );
    expect(lookup(link).map((row) => row.threadId)).toEqual([
      "thr_abc",
      "thr_z",
      "thr_y",
    ]);
    expect(
      lookup({ ...link, threadId: "thr_other" }).map((row) => row.threadId),
    ).toEqual(["thr_abc", "thr_z", "thr_y", "thr_other"]);
  });
});
