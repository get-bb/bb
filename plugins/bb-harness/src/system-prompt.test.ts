import { describe, expect, it } from "vitest";
import { CODE_MODES } from "./code-mode.js";
import {
  PREAMBLE_SECTION_KEY,
  splitInstructionSections,
  systemPromptFor,
} from "./system-prompt.js";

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
        "A script still running after 30 seconds goes on in the background",
      );
      expect(prompt).toContain(
        "in a message that begins `[bb background script` and is not from the person",
      );
      expect(prompt).toContain(
        "It is stopped after 60 minutes; ask for another limit, at most 240 minutes",
      );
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

  it("tells what a script costs, that it starts from nothing, where its output is cut, when bash rejects and what a template literal changes", () => {
    for (const mode of ["code-only", "both"] as const) {
      const prompt = systemPromptFor(mode);
      for (const said of [
        "A script is one round with the model, and the round is the slow and costly part.",
        "Put into one script everything you already know you want",
        "Print what you need from each result, not all of it.",
        "Each script starts from nothing: no variable or function of an earlier script exists.",
        "keep a JSON value with `store(key, value)` and read it back with `load(key)`",
        "What a script prints is cut at about 16,000 tokens, keeping its start and its end.",
        "Read the saved rest with `script_output`",
        'ask for more on the first line: `// @options: {"max_output_tokens": 30000}`',
        'with `"timeout_ms": 7200000` in the options of the first line',
        "also when the command fails, and `output` then ends with a line that says how it ended.",
        "It rejects only when the command could not be run at all: the machine is offline or suspended, or the directory does not exist.",
        "A command is stopped after 120 seconds unless `timeout_seconds` says otherwise.",
        "In a script that can go to the background it may be as long as the script has left",
        "not behind `nohup` with a log file to watch",
        "In a script that waits for its result (`yield_after_ms: null`), more than 600 is refused.",
        "is filled in, a backtick ends it, a backslash escapes.",
        "`write` the text to a file and run or use the file",
        'ask for its arguments first: `await tools.bb({ method: "help", args: "threads.spawn" })`; the skill "bb-sdk" lists every name.',
      ]) {
        expect(prompt, `${mode}: ${said}`).toContain(said);
      }
      expect(prompt.split("// @options:")).toHaveLength(2);
      expect(prompt).not.toContain("so check `exitCode`");
      expect(prompt).not.toContain("pkill");
    }
  });

  it("shows the calls that start a thread under this one and write to it, says where such a thread works, and how to read a report that arrived cut", () => {
    for (const mode of ["code-only", "both"] as const) {
      const prompt = systemPromptFor(mode);
      const example = /```js\n([\s\S]*?)\n```/u.exec(prompt)?.[1]?.split("\n");
      expect(example).toEqual([
        `const me = await tools.bb({ method: "self" });`,
        `const child = await tools.bb({ method: "threads.spawn", args: { parentThreadId: me.threadId, title: "...", prompt: "..." } });`,
        `// to say more to it later:`,
        `await tools.bb({ method: "threads.send", args: { threadId: child.id, prompt: "more ..." } });`,
      ]);
      for (const said of [
        "the child is a thread of bb harness in this thread's project",
        "It has no environment: one you pass is only a hint of where to work",
        "A thread of another provider (`providerId`) needs an `environment`.",
        'A long report arrives cut, with `[... output truncated` where it stops: read the whole of it before you act on it, with `(await tools.bb({ method: "threads.output", args: { threadId } })).output`.',
      ]) {
        expect(prompt, `${mode}: ${said}`).toContain(said);
      }
    }
  });

  it("says in every tool mode what a bb command is and that it knows the thread, and names the bb tool beside it only where there are scripts", () => {
    for (const mode of CODE_MODES) {
      const prompt = systemPromptFor(mode, { more: "Run `bb status`." });
      const section = prompt.indexOf("The bb command\nOther instructions");
      expect(section).toBeGreaterThan(prompt.indexOf("Skills\nA skill is"));
      expect(section).toBeLessThan(
        prompt.indexOf("Work the way a careful engineer would"),
      );
      for (const said of [
        "run it with `bash` on a machine that has it (`command -v bb`; the server's own machine does)",
        "The command is told which thread and project you are.",
        "`bb status` shows no environment, because this thread has none.",
      ]) {
        expect(prompt, `${mode}: ${said}`).toContain(said);
      }
      expect(prompt).not.toContain("BB_THREAD_ID");
      expect(
        prompt.includes(
          "For what the SDK can do, `tools.bb` needs no machine.",
        ),
      ).toBe(mode !== "direct");
    }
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
    expect(systemPromptFor("direct").length).toBeLessThan(2_500);
    expect(systemPromptFor("code-only").length).toBeLessThan(8_300);
    expect(systemPromptFor("both").length).toBeLessThan(8_300);
    expect(systemPromptFor("direct", { webSearch: true }).length).toBeLessThan(
      2_722,
    );
    for (const mode of ["code-only", "both"] as const) {
      expect(systemPromptFor(mode, { webSearch: true }).length).toBeLessThan(
        8_522,
      );
    }
  });

  it("always includes the plugin tools paragraph statically, and appends what bb sends as instructions after its own text", () => {
    for (const mode of CODE_MODES) {
      const plain = systemPromptFor(mode);
      expect(systemPromptFor(mode, { more: "  " })).toBe(plain);
      expect(plain).toContain("Plugin tools\nSome of your tools");
      const prompt = systemPromptFor(mode, {
        more: "\nThe house rules of this bb.\n",
      });
      expect(prompt.startsWith(plain)).toBe(true);
      const paragraph = prompt.indexOf("Plugin tools\nSome of your tools");
      const closing = prompt.indexOf("Work the way a careful engineer would");
      const more = prompt.indexOf("The house rules of this bb.");
      expect(paragraph).toBeGreaterThan(0);
      expect(closing).toBeGreaterThan(paragraph);
      expect(more).toBeGreaterThan(closing);
      expect(prompt.endsWith("The house rules of this bb.")).toBe(true);
      const said = sentences(plain);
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
    expect(systemPromptFor("direct", { more: "x" })).not.toMatch(
      /codemode|script|tools\.\w/u,
    );
  });

  it("splits plugin, dynamic, tool, user and folder instructions into independent sections", () => {
    expect(splitInstructionSections("   ")).toEqual([]);
    const combined = [
      "Preamble line.",
      'The following instructions come from the BB plugin "tool-fixture" for its tool "fixture_note":',
      "Use fixture_note.",
      'The following instructions come from the BB plugin "memory":',
      "Memory index\n- mem_1: initial",
      'The following instructions come from the BB plugin "connect":',
      "Remote URL: https://example.test",
      'The following dynamic instructions come from the BB plugin "browser-automation":',
      "Copy previewDirective once.",
      "The following user instructions come from <dataDir>/AGENTS.md:",
      "House style.",
      "The following folder instructions come from AGENTS.md:",
      "Folder rule.",
    ].join("\n\n");
    const sections = splitInstructionSections(combined);
    for (const entry of sections) {
      expect(entry.key).toMatch(/^[a-z][a-z0-9_-]*$/u);
    }
    expect(sections.map((entry) => entry.key)).toEqual([
      PREAMBLE_SECTION_KEY,
      expect.stringMatching(/^plugin_tool-fixture_tool_fixture_note_/u),
      "plugin_memory",
      "plugin_connect",
      "plugin_browser-automation_dynamic",
      expect.stringMatching(/^user_instructions_datadir_agents_md_/u),
      expect.stringMatching(/^folder_instructions_agents_md_/u),
    ]);
    expect(sections.map((entry) => entry.content).join("\n\n")).toBe(combined);
  });
});
