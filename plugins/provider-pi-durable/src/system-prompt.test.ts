import { describe, expect, it } from "vitest";
import { CODE_MODES } from "./code-mode.js";
import { systemPromptFor } from "./system-prompt.js";

function sentences(prompt: string): string[] {
  return prompt
    .split(/\n+|(?<=[.:])\s+/u)
    .map((sentence) => sentence.replace(/^- /u, "").trim())
    .filter((sentence) => sentence.length > 0);
}

describe("the server agent's system prompt", () => {
  it("says in every tool mode where the agent runs, how it reaches machines and what a skill is", () => {
    for (const mode of CODE_MODES) {
      const prompt = systemPromptFor(mode);
      for (const said of [
        "inside the bb server itself",
        "`machines` lists them",
        "take a required `machine`",
        "`skill` with no arguments lists the skills",
        "Work the way a careful engineer would",
      ]) {
        expect(prompt, `${mode}: ${said}`).toContain(said);
      }
    }
  });

  it("tells of scripts and the bb tool only where there are scripts", () => {
    expect(systemPromptFor("code-only")).toContain(
      "the only tool you call yourself",
    );
    expect(systemPromptFor("both")).toContain("You can call a tool directly");
    for (const mode of ["code-only", "both"] as const) {
      const prompt = systemPromptFor(mode);
      expect(prompt).toContain("`codemode`");
      expect(prompt).toContain("`tools.bb` calls bb itself");
      expect(prompt).toContain("A script survives a restart of the server");
      expect(prompt).toContain(
        "start a thread under this one from a script: `tools.bb` with the method `threads.spawn` and `parentThreadId` set to this thread's own id",
      );
      expect(prompt).toContain("do not wait for it and do not poll it");
    }
    const direct = systemPromptFor("direct");
    for (const absent of [
      "codemode",
      "script",
      "bb-sdk",
      "threads.spawn",
      "parentThreadId",
      "thread under this one",
    ]) {
      expect(direct, absent).not.toContain(absent);
    }
    expect(direct).not.toMatch(/tools\.\w/u);
  });

  it("says nothing twice", () => {
    for (const mode of CODE_MODES) {
      const said = sentences(systemPromptFor(mode));
      expect(said.filter((one, index) => said.indexOf(one) !== index)).toEqual(
        [],
      );
      const prompt = systemPromptFor(mode);
      for (const once of [
        "no default machine",
        "a name or id from",
        "inside the bb server",
        "lists them",
      ]) {
        expect(prompt.split(once), `${mode}: ${once}`).toHaveLength(2);
      }
    }
  });

  it("is short", () => {
    expect(systemPromptFor("direct").length).toBeLessThan(1_800);
    expect(systemPromptFor("code-only").length).toBeLessThan(3_800);
    expect(systemPromptFor("both").length).toBeLessThan(3_800);
  });
});
