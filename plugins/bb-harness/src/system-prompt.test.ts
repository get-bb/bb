import { describe, expect, it } from "vitest";
import { CODE_MODES } from "./code-mode.js";
import { systemPromptFor } from "./system-prompt.js";

function sentences(prompt: string): string[] {
  return prompt
    .split(/\n+|(?<=[.:])\s+/u)
    .map((sentence) => sentence.replace(/^- /u, "").trim())
    .filter((sentence) => sentence.length > 0);
}

describe("bb harness's system prompt", () => {
  it("says in every tool mode where the agent runs, how it reaches machines and what a skill is", () => {
    for (const mode of CODE_MODES) {
      const prompt = systemPromptFor(mode);
      for (const said of [
        "inside the bb server itself",
        "`machines` lists them",
        "take a required `machine`",
        "`save_attachment` puts one on a machine",
        "`skill` with no arguments lists the skills",
        "Work the way a careful engineer would",
      ]) {
        expect(prompt, `${mode}: ${said}`).toContain(said);
      }
      expect(
        prompt.startsWith("You are bb harness, the agent built into bb,"),
      ).toBe(true);
      expect(prompt.toLowerCase()).not.toContain("server agent");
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
      expect(prompt).toContain("Machines and environments of your own");
      expect(prompt).toContain("`hosts.experimental_create`");
      expect(prompt).toContain("`environments.experimental_create`");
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
    expect(systemPromptFor("direct").length).toBeLessThan(1_750);
    expect(systemPromptFor("code-only").length).toBeLessThan(4_700);
    expect(systemPromptFor("both").length).toBeLessThan(4_700);
    expect(systemPromptFor("direct", { webSearch: true }).length).toBeLessThan(
      1_972,
    );
    for (const mode of ["code-only", "both"] as const) {
      expect(systemPromptFor(mode, { webSearch: true }).length).toBeLessThan(
        4_922,
      );
    }
  });

  it("tells of web search only when the tool is offered", () => {
    for (const mode of CODE_MODES) {
      expect(systemPromptFor(mode)).not.toContain("web_search");
      const prompt = systemPromptFor(mode, { webSearch: true });
      expect(prompt).toContain("You can search the web with `web_search`.");
      const said = sentences(prompt);
      expect(said.filter((one, index) => said.indexOf(one) !== index)).toEqual(
        [],
      );
    }
  });

  it("adds a paragraph on plugin tools only for a thread that has some, and what bb sends as instructions after its own text", () => {
    for (const mode of CODE_MODES) {
      const plain = systemPromptFor(mode);
      expect(systemPromptFor(mode, { pluginTools: false, more: "  " })).toBe(
        plain,
      );
      expect(plain).not.toContain("Plugin tools");
      const prompt = systemPromptFor(mode, {
        pluginTools: true,
        more: "\nThe house rules of this bb.\n",
      });
      expect(prompt.startsWith(plain.slice(0, 200))).toBe(true);
      const paragraph = prompt.indexOf("Plugin tools\nSome of your tools");
      const closing = prompt.indexOf("Work the way a careful engineer would");
      const more = prompt.indexOf("The house rules of this bb.");
      expect(paragraph).toBeGreaterThan(0);
      expect(closing).toBeGreaterThan(paragraph);
      expect(more).toBeGreaterThan(closing);
      expect(prompt.endsWith("The house rules of this bb.")).toBe(true);
      const said = sentences(systemPromptFor(mode, { pluginTools: true }));
      expect(said.filter((one, index) => said.indexOf(one) !== index)).toEqual(
        [],
      );
      expect(prompt.split("inside the bb server")).toHaveLength(2);
      for (const told of [
        "they take no `machine`",
        "the answer comes later in a message of its own",
        "it was not called again",
      ]) {
        expect(prompt, `${mode}: ${told}`).toContain(told);
      }
    }
    expect(
      systemPromptFor("direct", { pluginTools: true, more: "x" }),
    ).not.toMatch(/codemode|script|tools\.\w/u);
  });
});
