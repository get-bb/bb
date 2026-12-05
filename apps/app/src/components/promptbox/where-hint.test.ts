import { describe, expect, it } from "vitest";
import type { ProjectSource } from "@bb/domain";
import {
  buildWhereHintProjectOptions,
  buildWhereHintRecents,
  formatWhereHintLabel,
  parseStoredWhereHintChoice,
  resolveWhereHint,
  serializeWhereHintChoice,
  whereHintChoiceForPick,
} from "./where-hint";

const hosts = [
  { id: "host_bee", name: "bee" },
  { id: "host_omarchy", name: "omarchy" },
];

function source(
  projectId: string,
  hostId: string,
  path: string,
  isDefault = false,
): ProjectSource {
  return {
    id: `src_${projectId}_${hostId}`,
    projectId,
    type: "local_path",
    hostId,
    path,
    isDefault,
    createdAt: 0,
    updatedAt: 0,
  };
}

const bb = {
  id: "proj_bb",
  name: "bb",
  sources: [
    source("proj_bb", "host_omarchy", "/home/sawyer/bb"),
    source("proj_bb", "host_bee", "/home/sawyer/projects/bb", true),
  ],
};
const docs = { id: "proj_docs", name: "docs", sources: [] };

describe("resolveWhereHint", () => {
  it("is no hint while the agent decides", () => {
    expect(
      resolveWhereHint({ choice: null, hosts, projectName: "bb" }),
    ).toBeNull();
  });

  it("names the composer's project together with the chosen machine", () => {
    const hint = resolveWhereHint({
      choice: { hostId: "host_bee" },
      hosts,
      projectName: "bb",
    });
    expect(hint).toEqual({
      hostId: "host_bee",
      hostName: "bee",
      projectName: "bb",
    });
    expect(hint && formatWhereHintLabel(hint)).toBe("bb on bee");
  });

  it("names a machine alone for a thread filed under no project", () => {
    const hint = resolveWhereHint({
      choice: { hostId: "host_omarchy" },
      hosts,
      projectName: null,
    });
    expect(hint && formatWhereHintLabel(hint)).toBe("omarchy");
  });

  it("drops a machine that is no longer enrolled, and a hint left naming nothing", () => {
    const projectOnly = resolveWhereHint({
      choice: { hostId: "host_gone" },
      hosts,
      projectName: "bb",
    });
    expect(projectOnly).toEqual({
      hostId: null,
      hostName: null,
      projectName: "bb",
    });
    expect(projectOnly && formatWhereHintLabel(projectOnly)).toBe("bb");
    expect(
      resolveWhereHint({
        choice: { hostId: "host_gone" },
        hosts,
        projectName: null,
      }),
    ).toBeNull();
    expect(
      resolveWhereHint({ choice: { hostId: null }, hosts, projectName: null }),
    ).toBeNull();
  });
});

describe("the where-hint menu's options", () => {
  it("offers each project with the machine and path it is checked out at by default", () => {
    expect(
      buildWhereHintProjectOptions({ hosts, projects: [bb, docs] }),
    ).toEqual([
      {
        projectId: "proj_bb",
        name: "bb",
        defaultSource: {
          hostId: "host_bee",
          hostName: "bee",
          path: "/home/sawyer/projects/bb",
        },
      },
      { projectId: "proj_docs", name: "docs", defaultSource: null },
    ]);
  });

  it("lists the project and machine pairs of recent threads once each, newest first", () => {
    const thread = (environmentHostId: string | null, at: number) => ({
      environmentHostId,
      latestAttentionAt: at,
    });
    const recents = buildWhereHintRecents({
      hosts,
      projects: [
        {
          ...bb,
          threads: [
            thread("host_bee", 10),
            thread("host_bee", 40),
            thread("host_omarchy", 20),

            thread(null, 90),

            thread("host_sandbox", 95),
          ],
        },
        { ...docs, threads: [thread("host_bee", 30)] },
      ],
    });
    expect(
      recents.map((recent) => [
        `${recent.projectName} on ${recent.hostName}`,
        recent.usedAt,
      ]),
    ).toEqual([
      ["bb on bee", 40],
      ["docs on bee", 30],
      ["bb on omarchy", 20],
    ]);
  });

  it("turns a picked row into the choice it leaves", () => {
    const projects = buildWhereHintProjectOptions({
      hosts,
      projects: [bb, docs],
    });
    expect(whereHintChoiceForPick({ kind: "agent-decides" }, projects)).toBe(
      null,
    );
    expect(
      whereHintChoiceForPick(
        { kind: "pair", projectId: "proj_bb", hostId: "host_omarchy" },
        projects,
      ),
    ).toEqual({ hostId: "host_omarchy" });
    expect(
      whereHintChoiceForPick(
        { kind: "project", projectId: "proj_bb" },
        projects,
      ),
    ).toEqual({ hostId: "host_bee" });
    expect(
      whereHintChoiceForPick(
        { kind: "project", projectId: "proj_docs" },
        projects,
      ),
    ).toEqual({ hostId: null });
    expect(
      whereHintChoiceForPick({ kind: "machine", hostId: "host_bee" }, projects),
    ).toEqual({ hostId: "host_bee" });
  });
});

describe("the stored where-hint choice", () => {
  it("round-trips a machine, a project alone and the agent deciding", () => {
    for (const choice of [{ hostId: "host_bee" }, { hostId: null }, null]) {
      expect(
        parseStoredWhereHintChoice(serializeWhereHintChoice(choice)),
      ).toEqual(choice);
    }
  });

  it("reads anything it does not understand as the agent deciding", () => {
    for (const stored of [null, "", "nope", "[]", '{"hostId":7}', '{"x":1}']) {
      expect(parseStoredWhereHintChoice(stored)).toBeNull();
    }
  });
});
