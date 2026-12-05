import { definePlugin, type ServerApi } from "@bb-box/agents-plugin";
import { section } from "@bb-box/agents-plugin/agent";
import { machines } from "../machines/contract.ts";

/** The files a repository keeps its instructions for agents in, the first found in a folder winning. */
const FILES = ["AGENTS.md", "CLAUDE.md"];
/** How much of the instructions is put into the prompt. */
const MAX_CHARS = 24_000;
/** How long what was read is taken as still so. A prompt that changes defeats the provider's cache. */
const KEEP_MS = 60_000;

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * Instructions a repository carries for agents: `AGENTS.md`, from the directory the thread
 * works in up to the repository's top. They are read from the thread's own worktree, as the
 * thread works on it, and are words for the model: nothing in them runs.
 */
export const instructionsPlugin = definePlugin({
  manifest: {
    id: "instructions",
    name: "Repository instructions",
    description: "Reads AGENTS.md from the repository a thread works in.",
    requires: ["machines"],
  },
  server(bb: ServerApi) {
    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const threadId = thread.id;
    let read: { cwd: string; at: number; text: string | undefined } | undefined;

    /** Every instructions file from the repository's top down to `cwd`, the nearer one last. */
    const gather = async (cwd: string): Promise<string | undefined> => {
      // One command finds the folders: from the working directory up to the repository's top,
      // or the working directory alone where it is in no repository.
      const names = FILES.map(quote).join(" ");
      const script = `top=$(git rev-parse --show-toplevel 2>/dev/null || pwd); d=$(pwd); while :; do for f in ${names}; do if [ -f "$d/$f" ]; then echo "$d/$f"; break; fi; done; [ "$d" = "$top" ] && break; n=$(dirname "$d"); [ "$n" = "$d" ] && break; d=$n; done`;
      const found = await bb.call(machines.exec, {
        threadId,
        command: script,
        cwd,
        timeoutMs: 10_000,
      });
      if (found.exitCode !== 0) return undefined;
      const paths = found.output
        .split("\n")
        .filter((line) => line.startsWith("/"))
        .reverse();
      const parts: string[] = [];
      for (const path of paths) {
        const { text } = await bb.call(machines.readFile, { threadId, path });
        if (text !== null && text.trim() !== "")
          parts.push(`From ${path}:\n\n${text.trim()}`);
      }
      if (parts.length === 0) return undefined;
      const whole = parts.join("\n\n");
      return whole.length > MAX_CHARS
        ? `${whole.slice(0, MAX_CHARS)}\n\n(The rest was left out: these instructions are longer than fits here. Read the files for all of them.)`
        : whole;
    };

    bb.agent.extend({
      sections: [
        section("repository-instructions", async () => {
          try {
            const { machine, cwd } = await bb.call(machines.current, {
              threadId,
            });
            // Only where the thread has settled on somewhere to work, on a machine with files.
            if (machine === null || cwd === null) return undefined;
            if (
              read !== undefined &&
              read.cwd === cwd &&
              bb.now() - read.at < KEEP_MS
            ) {
              return read.text;
            }
            const text = await gather(cwd);
            read = { cwd, at: bb.now(), text };
            return text;
          } catch {
            // Instructions that could not be read never fail a request.
            return read?.text;
          }
        }),
      ],
    });
  },
});
