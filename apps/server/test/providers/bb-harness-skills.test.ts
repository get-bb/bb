import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hosts } from "@bb/db";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import {
  completedItems,
  connectMachine,
  FAST_ECHO,
  installBbHarness,
  loadHostHandlers,
  scriptLine,
  BB_HARNESS_PLUGIN_ID,
  BB_HARNESS_PLUGIN_ROOT,
  BB_HARNESS_PROVIDER_ID,
  setSeam,
  setToolMode,
  toolItems,
  toolLine,
  type ItemRow,
  type Machine,
} from "../helpers/bb-harness.js";
import {
  api,
  createServerPlacedThread,
  waitForStatus,
} from "../helpers/server-placed.js";
import {
  startTestServer,
  type RunningTestServer,
} from "../helpers/test-app.js";

const SLOW = 30_000;

interface Listed {
  name: string;
  description: string;
  source: string;
  where: { machine: string; path: string } | null;
}

interface Read {
  name: string;
  source: string;
  where: { machine: string; path: string } | null;
  file: string;
  content: string;
  files: string[];
}

describe("skills for bb harness", () => {
  let harness: RunningTestServer;
  let directory: string;
  let machines: Machine[];
  let userSkill: string;

  beforeEach(async () => {
    await loadHostHandlers();
    machines = [];
    directory = await mkdtemp(join(tmpdir(), "bb-agent-skills-"));
    harness = await startTestServer({ seedFirstPartyProviders: false });
    harness.pluginService.bindSdk({ baseUrl: harness.baseUrl });
    setSeam(FAST_ECHO);
    await harness.pluginService.install("builtin:skills", { kind: "root" });
    await installBbHarness(harness);
    userSkill = join(harness.config.dataDir, "skills", "release-notes");
    await mkdir(join(userSkill, "references"), { recursive: true });
    await writeFile(
      join(userSkill, "SKILL.md"),
      "---\nname: release-notes\ndescription: Write the release notes the way this team does.\n---\n\n# Release notes\n\nStart from the merged pull requests.\n",
    );
    await writeFile(
      join(userSkill, "references", "tone.md"),
      "Plain words, no exclamation marks.\n",
    );
  }, 60_000);

  afterEach(async () => {
    setSeam({});
    for (const machine of machines) {
      machine.stop();
    }
    await harness.close();
    await rm(directory, { recursive: true, force: true });
  });

  async function run(prompt: string): Promise<string> {
    const thread = await createServerPlacedThread(
      harness,
      BB_HARNESS_PROVIDER_ID,
      prompt,
    );
    await waitForStatus(harness, thread.id, "idle", SLOW);
    return thread.id;
  }

  function tools(threadId: string): ItemRow[] {
    return toolItems(completedItems(harness, threadId));
  }

  async function returned<T>(code: string): Promise<T> {
    const threadId = await run(scriptLine(code));
    const text = String(
      tools(threadId).find((item) => item.tool === "codemode")?.result,
    );
    const output = text.split("Output:\n")[1];
    if (output === undefined || !text.startsWith("Script completed")) {
      throw new Error(`the script did not complete: ${text}`);
    }
    try {
      return JSON.parse(output) as T;
    } catch {
      return output as T;
    }
  }

  function failure(call: string): Promise<string> {
    return returned<string>(
      `try { await tools.skill(${call}); return "no error"; } catch (error) { return String(error.message ?? error); }`,
    );
  }

  it("E4: on a server with no machine at all, bb's own skill route lists the server's skills, and the agent lists them as instructions only and reads a skill's text and its other files", async () => {
    expect(harness.db.select().from(hosts).all()).toEqual([]);
    const route = await api<{ skills: { name: string; scope: string }[] }>(
      harness,
      "GET",
      `/projects/${PERSONAL_PROJECT_ID}/skills?environmentId=`,
    );
    expect(route.skills.map((skill) => [skill.name, skill.scope])).toEqual(
      expect.arrayContaining([
        ["bb-sdk", "plugin"],
        ["release-notes", "bb-user"],
      ]),
    );

    const result = await returned<{
      listed: { skills: Listed[] };
      sdk: Read;
      page: Read;
      mine: Read;
      tone: Read;
    }>(
      [
        `const listed = await tools.skill({});`,
        `const sdk = await tools.skill({ name: "bb-sdk" });`,
        `const page = await tools.skill({ name: "bb-sdk", file: "references/hosts.md" });`,
        `const mine = await tools.skill({ name: "Release-Notes" });`,
        `const tone = await tools.skill({ name: "release-notes", file: "references/tone.md" });`,
        `return { listed, sdk: { ...sdk, content: sdk.content.slice(0, 200) }, page: { ...page, content: page.content.slice(0, 80) }, mine, tone };`,
      ].join("\n"),
    );
    expect(harness.db.select().from(hosts).all()).toEqual([]);

    expect(result.listed.skills).toEqual(
      expect.arrayContaining([
        {
          name: "bb-sdk",
          description: expect.stringContaining("Call any bb SDK method"),
          source: `plugin ${BB_HARNESS_PLUGIN_ID}`,
          where: null,
        },
        {
          name: "release-notes",
          description: "Write the release notes the way this team does.",
          source: "user",
          where: null,
        },
      ]),
    );
    expect(result.sdk).toMatchObject({
      name: "bb-sdk",
      source: `plugin ${BB_HARNESS_PLUGIN_ID}`,
      where: null,
      file: "SKILL.md",
    });
    expect(result.sdk.content).toContain("name: bb-sdk");
    expect(result.sdk.files).toEqual(
      expect.arrayContaining([
        "SKILL.md",
        "references/threads.md",
        "references/full/threads.spawn.md",
      ]),
    );
    expect(result.page).toMatchObject({ file: "references/hosts.md" });
    expect(result.page.content).toContain("# bb SDK: hosts");
    expect(result.mine).toMatchObject({
      name: "release-notes",
      source: "user",
      where: null,
      files: ["SKILL.md", "references/tone.md"],
    });
    expect(result.mine.content).toContain(
      "Start from the merged pull requests.",
    );
    expect(result.tone.content).toBe("Plain words, no exclamation marks.\n");
  }, 90_000);

  it("E4: what the model reads says where a skill's files are: instructions only with no machine, and the machine and path once a machine that has them is connected", async () => {
    await setToolMode(harness, "direct");
    const alone = tools(await run(toolLine("skill", {})));
    expect(alone).toEqual([
      expect.objectContaining({ tool: "skill", status: "completed" }),
    ]);
    expect(String(alone[0]?.result)).toContain(
      "- release-notes (user; files: instructions only): Write the release notes the way this team does.",
    );
    expect(String(alone[0]?.result)).toContain(
      `- bb-sdk (plugin ${BB_HARNESS_PLUGIN_ID}; files: instructions only): `,
    );
    const text = String(
      tools(await run(toolLine("skill", { name: "release-notes" })))[0]?.result,
    );
    expect(text).toContain(
      "Skill release-notes (user), SKILL.md.\nIts files are on no machine you can reach (instructions only)",
    );
    expect(text).toContain("Its other files: references/tone.md.");
    expect(text).toContain("# Release notes");

    machines.push(
      connectMachine(harness, "bee", { dataDir: join(directory, "daemon") }),
    );
    const withMachine = String(
      tools(await run(toolLine("skill", {})))[0]?.result,
    );
    expect(withMachine).toContain(
      `- release-notes (user; files: bee:${userSkill}): `,
    );
    expect(withMachine).toContain(
      `- bb-sdk (plugin ${BB_HARNESS_PLUGIN_ID}; files: bee:${join(BB_HARNESS_PLUGIN_ROOT, "skills", "bb-sdk")}): `,
    );
    expect(
      String(
        tools(await run(toolLine("skill", { name: "release-notes" })))[0]
          ?.result,
      ),
    ).toContain(`Its files are on bee in ${userSkill}.`);
  }, 120_000);

  it("E4: a project's own skills are read from the machine and directory the agent names, alongside the server's", async () => {
    const checkout = join(directory, "checkout");
    const deploy = join(checkout, ".bb", "skills", "deploy");
    await mkdir(join(deploy, "scripts"), { recursive: true });
    await writeFile(
      join(deploy, "SKILL.md"),
      '---\nname: deploy\ndescription: "Ship this project to staging."\n---\n\nRun scripts/ship.sh from the checkout.\n',
    );
    await writeFile(join(deploy, "scripts", "ship.sh"), "echo shipped\n");
    machines.push(
      connectMachine(harness, "bee", { dataDir: join(directory, "daemon") }),
    );

    const result = await returned<{
      without: string[];
      listed: Listed[];
      read: Read;
      script: Read;
      ran: string;
    }>(
      [
        `const without = (await tools.skill({})).skills.map((skill) => skill.name);`,
        `const listed = (await tools.skill({ machine: "bee", directory: ${JSON.stringify(checkout)} })).skills;`,
        `const read = await tools.skill({ name: "deploy", machine: "bee", directory: ${JSON.stringify(checkout)} });`,
        `const script = await tools.skill({ name: "deploy", file: "scripts/ship.sh", machine: "bee", directory: ${JSON.stringify(checkout)} });`,
        `const ran = await tools.bash({ machine: read.where.machine, command: "sh " + read.where.path + "/scripts/ship.sh" });`,
        `return { without, listed, read, script, ran: ran.output };`,
      ].join("\n"),
    );
    expect(result.without).not.toContain("deploy");
    expect(result.listed[0]).toEqual({
      name: "deploy",
      description: "Ship this project to staging.",
      source: "project",
      where: { machine: "bee", path: deploy },
    });
    expect(result.listed.map((skill) => skill.name)).toEqual(
      expect.arrayContaining(["deploy", "bb-sdk", "release-notes"]),
    );
    expect(result.read).toMatchObject({
      name: "deploy",
      source: "project",
      where: { machine: "bee", path: deploy },
      files: ["SKILL.md", "scripts/ship.sh"],
    });
    expect(result.read.content).toContain(
      "Run scripts/ship.sh from the checkout.",
    );
    expect(result.script.content).toBe("echo shipped\n");
    expect(result.ran).toBe("shipped\n");
  }, 90_000);

  it("E4: an unknown skill, half of a machine and directory, an unknown machine, a path outside the skill and a missing file each say what is wrong", async () => {
    expect(await failure(`{ name: "nothing" }`)).toMatch(
      /^There is no skill "nothing"\. The skills are: release-notes, bb-sdk\.$/u,
    );
    expect(await failure(`{ machine: "bee" }`)).toMatch(
      /^Give machine and directory together/u,
    );
    expect(
      await failure(`{ machine: "nowhere", directory: "/tmp" }`),
    ).toContain(
      'There is no machine "nowhere". No machine is connected to this bb server.',
    );
    expect(
      await failure(`{ name: "release-notes", file: "../../secret" }`),
    ).toMatch(/^"\.\.\/\.\.\/secret" is not a file of a skill/u);
    expect(
      await failure(`{ name: "release-notes", file: "references/none.md" }`),
    ).toMatch(
      /^references\/none\.md of the skill "release-notes" could not be read: /u,
    );
  }, 120_000);
});
