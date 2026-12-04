import { describe, expect, it } from "vite-plus/test";

import {
  sameWhere,
  whereAmong,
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
  thread(
    "studio",
    "/home/u/worktrees/storefront-web/fix",
    "storefront-web",
    "09:00",
  ),
  thread(
    "sandbox-7f3a",
    "/home/user/repos/payments-api",
    "payments-api",
    "11:00",
    "acme/payments-api",
  ),
  thread("work-laptop", "/Users/u/src/infra", "infra", "08:00"),
  thread("work-laptop", "/~", null, "13:00"),
  {
    worktreePath: null,
    doCodeRepository: null,
    updatedAt: "2026-10-14T14:00:00.000Z",
  },
];

// The person's computers, as machines.list lists them: `server` none of her threads used.
const studio = { id: "m_studio", name: "studio" };
const laptop = { id: "m_laptop", name: "work-laptop" };
const server = { id: "m_server", name: "server" };
const computers = [server, studio, laptop];

describe("whereRecents", () => {
  const recents = whereRecents(threads, computers);

  it("lists each project on each of the person's computers once, the one used last first", () => {
    expect(
      recents.pairs.map((pair) => [
        pair.repository,
        pair.computer.id,
        pair.path,
      ]),
    ).toEqual([
      ["storefront-web", "m_studio", "/home/u/repos/storefront-web"],
      ["infra", "m_laptop", "/Users/u/src/infra"],
    ]);
  });

  it("lists the projects by name with where each was last, and keeps an owner once one was said", () => {
    expect(
      recents.projects.map((project) => [
        project.repository,
        project.remote,
        project.last.computer.name,
      ]),
    ).toEqual([
      ["storefront-web", "acme/storefront-web", "studio"],
      ["infra", undefined, "work-laptop"],
    ]);
  });

  it("offers every computer listed, those used last first, and nothing that is not listed (no sandbox)", () => {
    expect(recents.computers.map((computer) => computer.id)).toEqual([
      "m_laptop",
      "m_studio",
      "m_server",
    ]);
  });

  it("offers the computers alone where threads worked nowhere", () => {
    expect(whereRecents([threads.at(-1)!], computers)).toEqual({
      pairs: [],
      projects: [],
      computers,
    });
    expect(whereRecents(threads, [])).toEqual({
      pairs: [],
      projects: [],
      computers: [],
    });
  });
});

describe("a choice", () => {
  const recents = whereRecents(threads, computers);

  it("of a recent pair is the project, on its computer by id, in its folder there", () => {
    expect(whereOfPair(recents.pairs[0]!)).toEqual({
      repository: "storefront-web",
      remote: "acme/storefront-web",
      machineId: "m_studio",
      machine: "studio",
      path: "/home/u/repos/storefront-web",
    });
  });

  it("of a project alone goes where the project was last", () => {
    expect(whereOfProject(recents.projects[1]!)).toEqual({
      repository: "infra",
      machineId: "m_laptop",
      machine: "work-laptop",
      path: "/Users/u/src/infra",
    });
  });

  it("of a computer keeps the project, with its folder there only if it was there", () => {
    const chosen = whereOfProject(recents.projects[0]!);
    expect(whereOnComputer(chosen, laptop, recents)).toEqual({
      repository: "storefront-web",
      remote: "acme/storefront-web",
      machineId: "m_laptop",
      machine: "work-laptop",
    });
    expect(whereOnComputer(chosen, studio, recents)).toEqual(chosen);
    expect(whereOnComputer(null, server, recents)).toEqual({
      machineId: "m_server",
      machine: "server",
    });
  });

  it("is said in a few words", () => {
    expect(
      whereLabel({ repository: "infra", machineId: "m", machine: "studio" }),
    ).toBe("infra on studio");
    expect(whereLabel({ machine: "studio" })).toBe("studio");
    expect(whereLabel({ repository: "infra" })).toBe("infra");
  });

  it("is the same computer by its id, whatever it is called", () => {
    expect(
      sameWhere(
        { machineId: "m", machine: "old" },
        { machineId: "m", machine: "new" },
      ),
    ).toBe(true);
    expect(sameWhere({ machineId: "m" }, { machineId: "n" })).toBe(false);
  });
});

describe("a kept choice, against the computers the person may use now", () => {
  const kept = {
    repository: "infra",
    machineId: "m_laptop",
    machine: "work-laptop",
    path: "/Users/u/src/infra",
  };

  it("keeps a computer still listed, by the name it has now", () => {
    expect(whereAmong(kept, computers)).toEqual(kept);
    expect(whereAmong(kept, [{ id: "m_laptop", name: "lab" }])).toEqual({
      ...kept,
      machine: "lab",
    });
  });

  it("drops a computer no longer listed, and its folder: the agent decides", () => {
    expect(whereAmong(kept, [server])).toEqual({ repository: "infra" });
    expect(
      whereAmong({ machineId: "m_gone", machine: "gone" }, [server]),
    ).toBeNull();
  });

  it("takes one kept by name alone by its name, and is unchanged while the list is not known", () => {
    expect(whereAmong({ machine: "studio" }, computers)).toEqual({
      machineId: "m_studio",
      machine: "studio",
    });
    expect(whereAmong(kept, undefined)).toBe(kept);
    expect(whereAmong(null, computers)).toBeNull();
  });
});

describe("a stored choice", () => {
  it("is read back as it was kept", () => {
    const kept = {
      repository: "infra",
      remote: "acme/infra",
      machineId: "m_studio",
      machine: "studio",
      path: "/x",
    };
    expect(whereFromStored(JSON.stringify(kept))).toEqual(kept);
  });

  it("of a sandbox, kept by an older build, is no computer: the agent decides", () => {
    expect(whereFromStored('{"repository":"infra","newSandbox":true}')).toEqual(
      {
        repository: "infra",
      },
    );
    expect(whereFromStored('{"newSandbox":true}')).toBeNull();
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
