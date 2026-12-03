import { describe, expect, it } from "vite-plus/test";

import {
  whereFromStored,
  whereLabel,
  whereOfPair,
  whereOfProject,
  whereOnComputer,
  whereRecents,
} from "./doCodeWhere";

const thread = (
  machine: string,
  path: string,
  repository: string | null,
  at: string,
  remote?: string,
) => ({
  worktreePath: `dc://t_${at}/${machine}${path}`,
  doCodeRepository: repository,
  doCodeRepositoryRemote: remote,
  updatedAt: `2026-10-14T${at}:00.000Z`,
});

const threads = [
  thread(
    "studio",
    "/home/u/repos/storefront-web",
    "storefront-web",
    "12:00",
    "acme/storefront-web",
  ),
  thread("studio", "/home/u/worktrees/storefront-web/fix", "storefront-web", "09:00"),
  thread(
    "sandbox-7f3a",
    "/home/user/repos/payments-api",
    "payments-api",
    "11:00",
    "acme/payments-api",
  ),
  thread("work-laptop", "/Users/u/src/infra", "infra", "08:00"),
  thread("work-laptop", "/~", null, "13:00"),
  { worktreePath: null, doCodeRepository: null, updatedAt: "2026-10-14T14:00:00.000Z" },
];

describe("whereRecents", () => {
  const recents = whereRecents(threads);

  it("lists each project on each computer once, the one used last first", () => {
    expect(recents.pairs.map((pair) => [pair.repository, pair.machine, pair.path])).toEqual([
      ["storefront-web", "studio", "/home/u/repos/storefront-web"],
      ["payments-api", null, "/home/user/repos/payments-api"],
      ["infra", "work-laptop", "/Users/u/src/infra"],
    ]);
  });

  it("lists the projects by name with where each was last, and keeps an owner once one was said", () => {
    expect(
      recents.projects.map((project) => [project.repository, project.remote, project.last.machine]),
    ).toEqual([
      ["storefront-web", "acme/storefront-web", "studio"],
      ["payments-api", "acme/payments-api", null],
      ["infra", undefined, "work-laptop"],
    ]);
  });

  it("lists computers by name, the one used last first, and no thread's own sandbox", () => {
    expect(recents.computers.map((computer) => computer.machine)).toEqual([
      "work-laptop",
      "studio",
    ]);
  });

  it("has nothing for threads that worked nowhere", () => {
    expect(whereRecents([threads.at(-1)!])).toEqual({ pairs: [], projects: [], computers: [] });
  });
});

describe("a choice", () => {
  const recents = whereRecents(threads);

  it("of a recent pair is the project and where it was; on a sandbox, a new one", () => {
    expect(whereOfPair(recents.pairs[0]!)).toEqual({
      repository: "storefront-web",
      remote: "acme/storefront-web",
      machine: "studio",
      path: "/home/u/repos/storefront-web",
    });
    expect(whereOfPair(recents.pairs[1]!)).toEqual({
      repository: "payments-api",
      remote: "acme/payments-api",
      newSandbox: true,
    });
  });

  it("of a project alone goes where the project was last", () => {
    expect(whereOfProject(recents.projects[2]!)).toEqual({
      repository: "infra",
      machine: "work-laptop",
      path: "/Users/u/src/infra",
    });
  });

  it("of a computer keeps the project, with its path there only if it was there", () => {
    const chosen = whereOfProject(recents.projects[0]!);
    expect(whereOnComputer(chosen, "work-laptop", recents)).toEqual({
      repository: "storefront-web",
      remote: "acme/storefront-web",
      machine: "work-laptop",
    });
    expect(whereOnComputer(chosen, "studio", recents)).toEqual(chosen);
    expect(whereOnComputer(chosen, null, recents)).toEqual({
      repository: "storefront-web",
      remote: "acme/storefront-web",
      newSandbox: true,
    });
    expect(whereOnComputer(null, "studio", recents)).toEqual({ machine: "studio" });
  });

  it("is said in a few words", () => {
    expect(whereLabel({ repository: "infra", machine: "studio" })).toBe("infra on studio");
    expect(whereLabel({ repository: "infra", newSandbox: true })).toBe("infra on a new sandbox");
    expect(whereLabel({ machine: "studio" })).toBe("studio");
    expect(whereLabel({ repository: "infra" })).toBe("infra");
  });
});

describe("a stored choice", () => {
  it("is read back as it was kept", () => {
    const kept = { repository: "infra", remote: "acme/infra", machine: "studio", path: "/x" };
    expect(whereFromStored(JSON.stringify(kept))).toEqual(kept);
  });

  it("is nothing where what is stored is not one", () => {
    for (const raw of [
      null,
      "",
      "{",
      "[]",
      "7",
      '"studio"',
      "{}",
      '{"path":"/x"}',
      '{"machine":" "}',
    ]) {
      expect(whereFromStored(raw), String(raw)).toBeNull();
    }
  });
});
