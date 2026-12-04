import { describe, expect, it } from "vite-plus/test";
import type { WorkLogEntry } from "../../session-logic";
import { describeWork } from "./workHeadline";

let next = 0;
const entry = (fields: Partial<WorkLogEntry>): WorkLogEntry => ({
  id: `entry-${next++}`,
  createdAt: "2026-11-06T12:00:00.000Z",
  label: "Tool",
  tone: "tool",
  toolLifecycleStatus: "completed",
  ...fields,
});
const edit = (...files: string[]) =>
  entry({ itemType: "file_change", label: "File change", changedFiles: files });
const command = (text: string) =>
  entry({ itemType: "command_execution", label: "Command", command: text });

describe("describeWork", () => {
  it("names the files edited, two of them and how many more", () => {
    const headline = describeWork([
      edit("/w/src/theme.css"),
      edit("/w/src/Sidebar.tsx", "/w/src/theme.css"),
      edit("/w/src/App.tsx"),
    ]);
    expect(headline).toMatchObject({
      action: "edit",
      verb: "Edited",
      files: ["/w/src/theme.css", "/w/src/Sidebar.tsx"],
      moreFiles: 1,
      then: null,
      text: "Edited theme.css, Sidebar.tsx and 1 more",
    });
  });

  it("joins two files with and", () => {
    expect(describeWork([edit("a/one.ts", "b/two.ts")])?.text).toBe(
      "Edited one.ts and two.ts",
    );
  });

  it("leads with edits and counts the next kind of work", () => {
    const headline = describeWork([
      command("ls"),
      edit("x.ts"),
      command("pnpm test"),
    ]);
    expect(headline?.text).toBe("Edited x.ts, ran 2 commands");
    expect(headline?.action).toBe("edit");
  });

  it("counts commands", () => {
    expect(
      describeWork([command("ls"), command("pwd"), command("git status")])
        ?.text,
    ).toBe("Ran 3 commands");
    expect(describeWork([command("ls")])?.text).toBe("Ran 1 command");
  });

  it("says a turn of only thinking was thought", () => {
    expect(
      describeWork([
        entry({ itemType: "reasoning", tone: "thinking", detail: "Hm" }),
      ]),
    ).toMatchObject({ action: "reasoning", text: "Thought" });
  });

  it("has nothing to say of no work", () => {
    expect(describeWork([])).toBeNull();
  });
});
