import { expect, it } from "vitest";
import { emitGitOutput } from "../src/transcript.js";

it("preserves unfinished stdout when Git redraws stderr progress", () => {
  const output: string[] = [];
  emitGitOutput((entry) => output.push(entry.text), "checkout", {
    exitCode: 0,
    stdout: "created branch",
    stderr: "loading\rready\n",
  });
  expect(output).toEqual(["created branch", "ready"]);
});
