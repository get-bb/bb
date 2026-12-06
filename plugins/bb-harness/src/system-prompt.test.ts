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
        'ask for more on the first line: `// @options: {"max_output_tokens": 30000}`',
        'with `"timeout_ms": 1800000` in the options of the first line',
        "also when the command fails, and `output` then ends with a line that says how it ended.",
        "It rejects only when the command could not be run at all: the machine is offline or suspended, or the directory does not exist.",
        "A command runs for at most 600 seconds, and a longer `timeout_seconds` is refused.",
        "in the background, where it keeps running after the call returns, with its output in a file of its own: `nohup bash -c 'cmd; echo \"EXIT $?\"' > /tmp/name.log 2>&1 &`.",
        "Watch the file from a loop inside one script with `tools.wait`, not with one script per look.",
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
    expect(systemPromptFor("direct").length).toBeLessThan(2_060);
    expect(systemPromptFor("code-only").length).toBeLessThan(7_520);
    expect(systemPromptFor("both").length).toBeLessThan(7_520);
    expect(systemPromptFor("direct", { webSearch: true }).length).toBeLessThan(
      2_282,
    );
    for (const mode of ["code-only", "both"] as const) {
      expect(systemPromptFor(mode, { webSearch: true }).length).toBeLessThan(
        7_742,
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
