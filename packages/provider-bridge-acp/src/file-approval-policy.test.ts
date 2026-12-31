import { join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { FileApprovalHistory } from "./file-approval-policy.js";
import type { AcpToolCallOperationInput } from "./tool-call-operation.js";

const cwd = resolve("workspace");
const a = join(cwd, "left", "a.txt");
const b = join(cwd, "right", "a.txt");
const c = join(cwd, "NOTICE");
const edit = (...paths: string[]) => ({
  kind: "edit",
  locations: paths.map((path) => ({ path })),
});

function key(
  request: AcpToolCallOperationInput,
  ...updates: AcpToolCallOperationInput[]
) {
  const history = new FileApprovalHistory(cwd);
  for (const update of updates) history.observe(update);
  history.observe(request, true);
  return history.grantKey(null);
}

describe("file approval identity", () => {
  it("uses the complete set of paths, not their common scope or input order", () => {
    const pair = key(edit(a, b));
    expect(pair).not.toBeNull();
    expect(key(edit(b, a, b))).toBe(pair);
    expect(key(edit(a, "another.txt"))).not.toBe(pair);
    expect(key(edit(a))).not.toBe(pair);
    expect(key(edit(a))).not.toBe(key(edit(b)));
    expect(key(edit("left/./a.txt"))).toBe(key(edit(a)));
    expect(key(edit(a, join(a, "child")))).not.toBe(key(edit(a)));
    const history = new FileApprovalHistory(cwd);
    history.observe(edit(a), true);
    expect(history.grantKey(a)).not.toBe(history.grantKey(null));
  });

  it("separates edits, creates and deletes, including opposite assignments to a pair", () => {
    const create = {
      type: "diff" as const,
      path: a,
      oldText: null,
      newText: "first",
    };
    const remove = (path: string) => ({ ...edit(path), kind: "delete" });
    const keys = [
      key(edit(a)),
      key(remove(a)),
      key({ kind: "edit", content: [create] }),
    ];
    expect(keys).not.toContain(null);
    expect(new Set(keys).size).toBe(3);
    const request = { ...edit(a, b), kind: "other" };
    const mixed = key(request, edit(a), remove(b));
    expect(mixed).not.toBeNull();
    expect(key(request, remove(b), edit(a))).toBe(mixed);
    expect(key(request, remove(a), edit(b))).not.toBe(mixed);
    expect(key(request, edit(a), remove(b), edit(b), remove(b))).toBeNull();
  });

  it("requires a complete unambiguous request even after a later correction", () => {
    expect(key(edit(a), edit(a, b))).toBeNull();
    expect(key(edit(a, b), edit(a))).toBeNull();
    expect(key(edit(a), edit(a), edit(b), edit(a))).toBeNull();
    expect(key(edit(a), edit(a), { kind: "delete" }, edit(a))).toBeNull();
    expect(key({ kind: "other" }, edit(a))).toBeNull();
    expect(key(edit(a, "  "))).toBeNull();
    expect(key(edit("https://example.org/a"))).toBeNull();
    expect(key(edit(a), { title: "working", kind: "other" })).toBe(
      key(edit(a)),
    );
    const update = {
      type: "diff" as const,
      path: a,
      oldText: "x",
      newText: "y",
    };
    expect(key({ ...edit(b), content: [update] })).toBeNull();
    const history = new FileApprovalHistory(cwd);
    history.observe({ ...edit(a), kind: "other" }, true);
    history.observe(edit(a), true);
    expect(history.grantKey(a)).toBeNull();
    expect(key({ kind: "delete", content: [update] })).toBeNull();
    expect(
      key({ kind: "other", content: [{ ...update, newText: "" }] }),
    ).toBeNull();
  });

  it("checks raw targets even when locations take precedence", () => {
    expect(key({ kind: "edit", rawInput: { file_path: a } })).toBe(
      key(edit(a)),
    );
    for (const rawInput of [
      { path: a, filePath: b },
      { filepath: b },
      { target_file: "" },
      { edits: [{ file_path: b }] },
    ]) {
      expect(key({ ...edit(a), rawInput })).toBeNull();
    }
  });

  describe.each([
    { file: c },
    { source: a, destination: b },
    { source: a, destination: c },
    { move: { from: a, to: b } },
    { move: { from: a, to: c } },
  ])("incomplete locations with raw input %j", (rawInput) => {
    const request = { locations: [{ path: a }], rawInput };

    it.each(["edit", "delete"])(
      "cannot reuse the %s grant for the visible path",
      (kind) => {
        const start = { ...edit(a), kind };
        const granted = key(start, start);
        expect(granted).not.toBeNull();
        expect(key({ locations: start.locations }, start)).toBe(granted);
        expect(key(request, start)).toBeNull();
      },
    );

    it("retains ambiguity from the start or an update before the request", () => {
      expect(key(edit(a), { ...edit(a), rawInput })).toBeNull();
      expect(key(edit(a), edit(a), { rawInput })).toBeNull();
    });

    it("invalidates a pending grant even on a completion update", () => {
      const history = new FileApprovalHistory(cwd);
      history.observe(edit(a));
      history.observe(edit(a), true);
      expect(history.grantKey(a)).not.toBeNull();
      const update = { ...request, kind: "other", status: "completed" };
      history.observe(update);
      expect(history.grantKey(a)).toBeNull();
      history.observe(edit(a));
      expect(history.grantKey(a)).toBeNull();
    });
  });

  it("rejects unsupported arguments even alongside a matching target", () => {
    for (const rawInput of [
      null,
      a,
      [a],
      { files: a },
      { path: a, extra: "opaque" },
      { path: a, details: { file: c } },
      { path: a, filePath: [a] },
    ]) {
      expect(key({ ...edit(a), rawInput })).toBeNull();
    }
  });

  it.each(["edit", "delete"])(
    "keeps unambiguous %s arguments reusable across calls",
    (kind) => {
      const start = { ...edit(a), kind };
      const granted = key(start);
      expect(granted).not.toBeNull();
      for (const rawInput of [
        { path: a },
        { filePath: a },
        { file_path: a },
        { filepath: a },
        { target_file: a },
        { parentDir: join(cwd, "left"), path: a, file_path: "left/a.txt" },
      ]) {
        expect(key({ locations: start.locations, rawInput }, start)).toBe(
          granted,
        );
      }
    },
  );

  it("keeps command arguments out of file approvals", () => {
    const history = new FileApprovalHistory(cwd);
    history.observe(
      { kind: "execute", rawInput: { command: "uname", path: a } },
      true,
    );
    expect(history.isFileRequest).toBe(false);
    expect(history.grantKey(a)).toBeNull();
  });

  it.each([
    ["docs", "docs"],
    ["./docs", join(cwd, "docs")],
    [join(cwd, "docs") + sep, "docs"],
    ["../outside/docs", resolve(cwd, "../outside/docs")],
    [resolve(cwd, "../outside/docs"), "../outside/./docs"],
  ])(
    "does not grant an edit of just the write root %s (parent %s)",
    (path, parentDir) => {
      const request = { ...edit(path), rawInput: { parentDir } };
      const history = new FileApprovalHistory(cwd);
      history.observe(request, true);
      expect(history.isFileRequest).toBe(true);
      expect(history.grantKey(resolve(cwd, path))).toBeNull();
      expect(key({ ...request, kind: "other" }, edit(path))).toBeNull();
      expect(key(request, edit(path))).toBeNull();
      expect(key(edit(path), request)).toBeNull();
    },
  );

  const otherDrive = cwd.toUpperCase().startsWith("Q:") ? "P:" : "Q:";
  const windowsSessions = [otherDrive + "\\work", "\\\\server\\share\\work"];

  it.runIf(sep === "\\").each(
    windowsSessions.flatMap((sessionDir) => [
      [sessionDir, "docs", "\\work\\docs"],
      [sessionDir, "\\work\\docs", "docs"],
      [sessionDir, "..\\outside\\docs", "\\outside\\docs"],
      [sessionDir, "\\outside\\docs", "..\\outside\\docs"],
    ]),
  )(
    "asks in %s when location %s and parent %s may name the same root",
    (sessionDir, location, parentDir) => {
      const history = new FileApprovalHistory(sessionDir);
      history.observe({ ...edit(location), rawInput: { parentDir } }, true);
      expect(history.grantKey(null)).toBeNull();
    },
  );

  it.runIf(sep === "\\").each(windowsSessions)(
    "requires a volume for rooted paths in %s and preserves explicit targets",
    (sessionDir) => {
      const file = join(sessionDir, "docs", "notes.txt");
      const parentDir = join(sessionDir, "docs");
      const grant = (request: AcpToolCallOperationInput) => {
        const history = new FileApprovalHistory(sessionDir);
        history.observe(request, true);
        return history.grantKey(null);
      };
      expect(grant(edit("\\work\\docs\\notes.txt"))).toBeNull();
      expect(grant(edit("/work/docs/notes.txt"))).toBeNull();
      expect(grant(edit(file))).not.toBeNull();
      expect(grant(edit("docs/notes.txt"))).toBe(grant(edit(file)));
      expect(
        grant({ ...edit(parentDir), kind: "delete", rawInput: { parentDir } }),
      ).not.toBeNull();
    },
  );

  it("uses parent directory evidence across updates, including while approval is pending", () => {
    const root = { rawInput: { parentDir: join(cwd, "docs") } };
    expect(key(edit("docs"), root)).toBeNull();
    const history = new FileApprovalHistory(cwd);
    history.observe(edit("docs"), true);
    expect(history.grantKey(null)).not.toBeNull();
    history.observe(root);
    expect(history.grantKey(null)).toBeNull();
  });

  it("preserves explicit file edits and directory deletions with a parent directory", () => {
    const parentDir = join(cwd, "docs");
    const file = join(parentDir, "notes.txt");
    const rawInput = { parentDir, filepath: file };
    const remove = { ...edit(parentDir), kind: "delete" };
    expect(key({ ...edit(file), rawInput })).toBe(key(edit(file)));
    expect(key({ ...edit(file, parentDir), rawInput })).toBe(
      key(edit(file, parentDir)),
    );
    expect(key({ ...remove, rawInput: { parentDir } })).toBe(key(remove));
    expect(key({ ...edit(parentDir), rawInput })).toBeNull();
  });

  it("keeps local path semantics for POSIX paths and Windows volumes", () => {
    const child = join(a, "child.txt");
    const request = { ...edit(a, child), kind: "other" };
    const parent = { ...edit(a), kind: "delete" };
    expect(key(request, parent, edit(child))).toBeNull();
    expect(key(request, edit(child), parent)).toBeNull();
    expect(key(edit("/left/a"))).not.toBeNull();
    expect(key(edit("/left/a"))).not.toBe(key(edit("/right/a")));
    if (sep === "\\") {
      expect(key(edit("C:/dir/file"))).not.toBeNull();
      expect(key(edit("C:/dir/file"))).toBe(key(edit("C:\\dir\\file")));
      expect(key(edit("C:/dir/file"))).not.toBe(key(edit("D:/dir/file")));
      expect(key(edit("C:relative"))).toBeNull();
    } else {
      expect(key(edit("C:/dir/file"))).toBeNull();
      expect(key(edit("a\\file"))).not.toBe(key(edit("a/file")));
    }
  });
});
