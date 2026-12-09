import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CLAUDE_SKILL_PLUGIN_NAME,
  createClaudeSkillPluginsRoot,
  ensureClaudeSkillPlugin,
  filterClaudeSkillRoots,
} from "../skill-plugins.js";

describe("claude skill plugins", () => {
  let baseDir: string;

  beforeEach(() => {
    baseDir = mkdtempSync(join(tmpdir(), "bb-claude-skill-plugins-test-"));
  });

  afterEach(() => {
    rmSync(baseDir, { recursive: true, force: true });
  });

  function stageSkills(name: string): string {
    const root = join(baseDir, `stage-${name}`, "skills");
    mkdirSync(join(root, "demo"), { recursive: true });
    writeFileSync(
      join(root, "demo", "SKILL.md"),
      "---\nname: demo\ndescription: demo\n---\n",
    );
    return root;
  }

  it("omits identical native skills per workspace without hiding different content with the same name", async () => {
    const cwd = join(baseDir, "workspace");
    const claudeDir = join(baseDir, "home", ".claude");
    const native = join(cwd, ".claude", "skills", "demo");
    mkdirSync(native, { recursive: true });
    mkdirSync(join(cwd, ".git"));
    const staged = stageSkills("native-overlap");
    writeFileSync(
      join(native, "SKILL.md"),
      readFileSync(join(staged, "demo", "SKILL.md")),
    );
    const args = {
      roots: [{ id: "r", path: staged }],
      cwd,
      claudeDir,
      pluginsRoot: createClaudeSkillPluginsRoot(baseDir),
    };
    expect(await filterClaudeSkillRoots(args)).toEqual([]);
    writeFileSync(
      join(native, "SKILL.md"),
      "---\nname: demo\ndescription: Different instructions\n---\n",
    );
    expect(await filterClaudeSkillRoots(args)).toEqual(args.roots);
  });

  it("is idempotent for a root and re-points the link when the root moves", () => {
    const pluginsRoot = createClaudeSkillPluginsRoot(baseDir);
    const first = stageSkills("a");
    const second = stageSkills("b");
    const pluginPath = ensureClaudeSkillPlugin({
      pluginsRoot,
      root: { id: "r", path: first },
    });
    expect(pluginPath.startsWith(pluginsRoot)).toBe(true);
    expect(
      ensureClaudeSkillPlugin({ pluginsRoot, root: { id: "r", path: first } }),
    ).toBe(pluginPath);
    expect(readlinkSync(join(pluginPath, "skills"))).toBe(first);

    const movedPluginPath = ensureClaudeSkillPlugin({
      pluginsRoot,
      root: { id: "r", path: second },
    });
    expect(movedPluginPath).not.toBe(pluginPath);
    expect(readlinkSync(join(movedPluginPath, "skills"))).toBe(second);
  });

  it("keeps the stable name across catalog changes and suffixes only a colliding second root", () => {
    const pluginsRoot = createClaudeSkillPluginsRoot(baseDir);
    const first = stageSkills("a");
    const second = stageSkills("b");
    const nameOf = (pluginPath: string): string =>
      (
        JSON.parse(
          readFileSync(
            join(pluginPath, ".claude-plugin", "plugin.json"),
            "utf8",
          ),
        ) as { name: string }
      ).name;

    expect(
      nameOf(
        ensureClaudeSkillPlugin({
          pluginsRoot,
          root: { id: "global-skills:aaaa", path: first },
        }),
      ),
    ).toBe(CLAUDE_SKILL_PLUGIN_NAME);
    expect(
      nameOf(
        ensureClaudeSkillPlugin({
          pluginsRoot,
          root: { id: "global-skills:bbbb", path: second },
        }),
      ),
    ).toBe(CLAUDE_SKILL_PLUGIN_NAME);

    const takenNames = new Map<string, string>();
    const a = ensureClaudeSkillPlugin({
      pluginsRoot,
      root: { id: "global-skills:aaaa", path: first },
      takenNames,
    });
    const b = ensureClaudeSkillPlugin({
      pluginsRoot,
      root: { id: "global-skills:bbbb", path: second },
      takenNames,
    });
    expect(nameOf(a)).toBe(CLAUDE_SKILL_PLUGIN_NAME);
    expect(nameOf(b)).toMatch(/^bb-global-skills-[0-9a-f]{8}$/u);
  });

  it("uses a deterministic per-profile directory and keeps a fixed global-skills plugin path across sessions and catalog swaps", () => {
    const defaultA = createClaudeSkillPluginsRoot(baseDir);
    const defaultB = createClaudeSkillPluginsRoot(baseDir);
    expect(defaultA).toBe(defaultB);

    const profileA = createClaudeSkillPluginsRoot(
      baseDir,
      join(baseDir, "claude-profile-a"),
    );
    const profileAAgain = createClaudeSkillPluginsRoot(
      baseDir,
      join(baseDir, "claude-profile-a"),
    );
    const profileB = createClaudeSkillPluginsRoot(
      baseDir,
      join(baseDir, "claude-profile-b"),
    );
    expect(profileA).toBe(profileAAgain);
    expect(profileA).not.toBe(defaultA);
    expect(profileA).not.toBe(profileB);

    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);
    const skillsA = join(baseDir, "runtime", "global-skills", hashA, "skills");
    const skillsB = join(baseDir, "runtime", "global-skills", hashB, "skills");
    for (const [dir, marker] of [
      [skillsA, "A"],
      [skillsB, "B"],
    ] as const) {
      mkdirSync(join(dir, "demo"), { recursive: true });
      writeFileSync(join(dir, "demo", "SKILL.md"), `marker-${marker}\n`);
    }

    const firstPath = ensureClaudeSkillPlugin({
      pluginsRoot: defaultA,
      root: { id: `global-skills:${hashA}`, path: skillsA },
    });
    const secondPath = ensureClaudeSkillPlugin({
      pluginsRoot: defaultB,
      root: { id: `global-skills:${hashB}`, path: skillsB },
    });

    expect(firstPath).toBe(secondPath);
    const currentLink = join(defaultA, "global-skills-current");
    expect(lstatSync(currentLink).isSymbolicLink()).toBe(true);
    expect(readlinkSync(currentLink)).toBe(skillsB);
    expect(readlinkSync(join(firstPath, "skills"))).toBe(currentLink);
    expect(
      readFileSync(join(firstPath, "skills", "demo", "SKILL.md"), "utf8"),
    ).toBe("marker-B\n");

    const missingSkills = join(
      baseDir,
      "runtime",
      "global-skills",
      "c".repeat(64),
      "skills",
    );
    const afterStale = ensureClaudeSkillPlugin({
      pluginsRoot: defaultA,
      root: { id: `global-skills:${"c".repeat(64)}`, path: missingSkills },
    });
    expect(afterStale).toBe(firstPath);
    expect(readlinkSync(currentLink)).toBe(skillsB);
  });

  it("swaps global-skills-current atomically without a missing-symlink gap under concurrent readers and writers", async () => {
    const pluginsRoot = createClaudeSkillPluginsRoot(baseDir);
    const hashA = "d".repeat(64);
    const hashB = "e".repeat(64);
    const skillsA = join(baseDir, "runtime", "global-skills", hashA, "skills");
    const skillsB = join(baseDir, "runtime", "global-skills", hashB, "skills");
    for (const [dir, marker] of [
      [skillsA, "A"],
      [skillsB, "B"],
    ] as const) {
      mkdirSync(join(dir, "demo"), { recursive: true });
      writeFileSync(join(dir, "demo", "SKILL.md"), `marker-${marker}\n`);
    }

    const pluginPath = ensureClaudeSkillPlugin({
      pluginsRoot,
      root: { id: `global-skills:${hashA}`, path: skillsA },
    });
    const currentLink = join(pluginsRoot, "global-skills-current");
    expect(lstatSync(currentLink).isSymbolicLink()).toBe(true);

    const readerScript = `
      import { lstatSync, readFileSync } from "node:fs";
      import { join } from "node:path";
      const [pluginPath, currentLink, iterations] = process.argv.slice(1);
      process.stdout.write("READY\\n");
      const seen = new Set();
      for (let i = 0; i < Number(iterations); i++) {
        if (!lstatSync(currentLink).isSymbolicLink()) {
          throw new Error("global-skills-current is not a symlink");
        }
        const manifest = JSON.parse(
          readFileSync(join(pluginPath, ".claude-plugin", "plugin.json"), "utf8"),
        );
        if (manifest.skills !== "./skills") {
          throw new Error("unexpected manifest skills: " + String(manifest.skills));
        }
        const content = readFileSync(join(pluginPath, "skills", "demo", "SKILL.md"), "utf8");
        if (content !== "marker-A\\n" && content !== "marker-B\\n") {
          throw new Error("unexpected skill content: " + content);
        }
        seen.add(content.trim());
      }
      process.stdout.write("SEEN:" + [...seen].sort().join(",") + "\\n");
    `;

    let readerDone = false;
    let seenLine = "";
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        readerScript,
        pluginPath,
        currentLink,
        "1200",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    const ready = new Promise<void>((resolveReady, rejectReady) => {
      let stdout = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
        if (stdout.includes("READY\n")) {
          resolveReady();
        }
        const match = /SEEN:(.+)\n/.exec(stdout);
        if (match) {
          seenLine = match[1] ?? "";
        }
      });
      child.once("error", rejectReady);
      child.once("exit", (code) => {
        if (!stdout.includes("READY\n")) {
          rejectReady(
            new Error(`reader exited ${code} before READY: ${stderr}`),
          );
        }
      });
    });
    const reader = new Promise<void>((resolvePromise, rejectPromise) => {
      child.once("exit", (code) => {
        readerDone = true;
        if (code === 0) resolvePromise();
        else rejectPromise(new Error(`reader exited ${code}: ${stderr}`));
      });
    });

    await ready;
    let swaps = 0;
    while (!readerDone || swaps < 40) {
      const target =
        swaps % 2 === 0
          ? { id: `global-skills:${hashB}`, path: skillsB }
          : { id: `global-skills:${hashA}`, path: skillsA };
      expect(
        ensureClaudeSkillPlugin({
          pluginsRoot,
          root: target,
        }),
      ).toBe(pluginPath);
      swaps += 1;
      if (swaps % 4 === 0) {
        await new Promise((resolveTick) => setImmediate(resolveTick));
      }
      if (swaps > 5000) {
        break;
      }
    }

    await reader;
    expect(swaps).toBeGreaterThanOrEqual(40);
    expect(seenLine).toContain("marker-A");
    expect(seenLine).toContain("marker-B");
    expect(
      readdirSync(pluginsRoot).filter((name) => name.startsWith(".")),
    ).toEqual([]);
    expect(
      readdirSync(join(pluginPath, ".claude-plugin")).filter((name) =>
        name.startsWith("."),
      ),
    ).toEqual([]);
  });
});
