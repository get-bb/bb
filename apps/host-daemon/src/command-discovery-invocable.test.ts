import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { listHostCommands } from "./command-handlers/list-commands.js";

it("lists only user-invocable Claude Code skills without changing other providers", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "bb-native-skill-"));
  try {
    for (const [name, flag] of [
      ["internal-checklist", "user-invocable: false\n"],
      ["explicit-command", "user-invocable: true\n"],
      ["default-command", ""],
    ]) {
      const directory = path.join(cwd, ".claude", "skills", name);
      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(directory, "SKILL.md"),
        `---\nname: ${name}\ndescription: A test skill.\n${flag}---\nReview the example.\n`,
      );
    }

    const list = async (providerId: string) => {
      const result = await listHostCommands(
        {
          type: "host.list_commands",
          cwd,
          provider: {
            providerId,
            declaredRoots: {
              skills: {
                user: [],
                project: [
                  {
                    path: ".claude/skills",
                    recursive: false,
                    ancestors: false,
                    namePrefix: "",
                  },
                ],
              },
              commands: { user: [], project: [] },
            },
            resolver: null,
          },
          resolution: { contributedEnv: [], timeoutMs: 1_000 },
        },
        { logger: { debug: vi.fn(), warn: vi.fn() } },
        new AbortController().signal,
      );
      return result.commands.map(({ name }) => name).sort();
    };

    expect(await list("test-provider")).toEqual([
      "default-command",
      "explicit-command",
      "internal-checklist",
    ]);
    expect(await list("claude-code")).toEqual([
      "default-command",
      "explicit-command",
    ]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
