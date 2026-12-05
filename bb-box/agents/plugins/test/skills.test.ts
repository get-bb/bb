import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { definePlugin, type ServerApi } from "@bb-box/agents-plugin";
import { defineTool, Type } from "@bb-box/agents-plugin/agent";
import type { ThreadState } from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { machines } from "../machines/contract.ts";
import {
  type SkillDetail,
  type SkillSummary,
  skills,
} from "../skills/contract.ts";
import { bundledSkills } from "../skills/bundled-skills.ts";
import {
  fetchSkill,
  parseFrontmatter,
  setSkillFetch,
  skillsPlugin,
  skillsText,
  validateSkill,
} from "../skills/server.ts";
import {
  type Bb,
  callTool,
  deployment,
  newThread,
  settled,
} from "./helpers.ts";
import { STAND_IN_BARE } from "./stand-in-computer.ts";

const SKILL =
  "---\nname: pdf-tools\ndescription: Work with PDF files\n---\n# PDF tools\n";

/** A tiny GitHub: the contents API and raw files for one repository. */
const github = (requests: string[]) => async (url: string) => {
  requests.push(url);
  const listing = (entries: object[]) => Response.json(entries);
  const file = (path: string, size = 10) => ({
    type: "file",
    path,
    size,
    download_url: `https://raw.githubusercontent.com/acme/skills/main/${path}`,
  });
  if (
    url ===
    "https://api.github.com/repos/acme/skills/contents/skills/pdf-tools?ref=main"
  ) {
    return listing([
      file("skills/pdf-tools/SKILL.md"),
      {
        type: "dir",
        path: "skills/pdf-tools/scripts",
        size: 0,
        download_url: null,
      },
    ]);
  }
  if (
    url ===
    "https://api.github.com/repos/acme/skills/contents/skills/pdf-tools/scripts?ref=main"
  ) {
    return listing([file("skills/pdf-tools/scripts/merge.sh")]);
  }
  if (url.endsWith("/skills/pdf-tools/SKILL.md")) return new Response(SKILL);
  if (url.endsWith("/scripts/merge.sh"))
    return new Response("#!/bin/sh\necho merge\n");
  if (url === "https://api.github.com/repos/acme/empty/contents/")
    return listing([file("README.md")]);
  return new Response("not found", { status: 404 });
};

describe("skill format", () => {
  it("reads plain, quoted and block descriptions", () => {
    expect(
      parseFrontmatter("---\nname: a\ndescription: Plain text here\n---\nBody"),
    ).toEqual({
      name: "a",
      description: "Plain text here",
      body: "Body",
    });
    expect(
      parseFrontmatter(
        '---\nname: a\ndescription: "Has: a colon"\nlicense: MIT\n---\n',
      ).description,
    ).toBe("Has: a colon");
    expect(
      parseFrontmatter("---\ndescription: 'It''s quoted'\n---\n").description,
    ).toBe("It's quoted");
    expect(
      parseFrontmatter(
        "---\nname: a\ndescription: >\n  Folded across\n  two lines.\nother: x\n---\nB",
      ).description,
    ).toBe("Folded across two lines.");
    expect(
      parseFrontmatter(
        "---\r\nname: a\r\ndescription: |\r\n  Kept\r\n  apart\r\n---\r\nB",
      ),
    ).toEqual({ name: "a", description: "Kept\napart", body: "B" });
    expect(parseFrontmatter("No frontmatter at all")).toEqual({
      body: "No frontmatter at all",
    });
  });

  it("rejects skills that could not be used", () => {
    const skill = (frontmatter: string) => ({
      "SKILL.md": `---\n${frontmatter}\n---\nBody`,
    });
    expect(
      validateSkill(
        "good-name",
        skill("name: good-name\ndescription: Does a thing"),
      ),
    ).toBe("Does a thing");
    expect(() => validateSkill("Bad Name", skill("description: x"))).toThrow(
      "not a valid skill name",
    );
    expect(() => validateSkill("a", { "README.md": "x" })).toThrow(
      "needs a SKILL.md",
    );
    expect(() => validateSkill("a", skill("name: a"))).toThrow(
      "needs a description",
    );
    expect(() => validateSkill("a", skill("name: b\ndescription: x"))).toThrow(
      'named "b"',
    );
    expect(() =>
      validateSkill("a", { ...skill("description: x"), "../escape.sh": "x" }),
    ).toThrow("not a valid file path");
    expect(() =>
      validateSkill("a", { ...skill("description: x"), ["__proto__"]: "x" }),
    ).toThrow("not a valid file path");
    expect(() =>
      validateSkill("a", {
        ...skill("description: x"),
        "big.txt": "x".repeat(600_000),
      }),
    ).toThrow("the limit is");
  });

  it("lists skills in the prompt the same way each time, and stops at its budget", () => {
    const one = (
      name: string,
      description: string,
      source: SkillSummary["source"] = "agent",
    ): SkillSummary => ({
      name,
      description,
      source,
      origin: null,
      enabled: true,
      updatedAt: 0,
      files: ["SKILL.md"],
    });
    const few = [one("a", "First"), one("b", "Second", "repository")];
    expect(skillsText(few)).toBe(
      skillsText(few.map((skill) => ({ ...skill, updatedAt: 9 }))),
    );
    expect(skillsText(few)).toContain(
      "- a: First\n- b: Second (in this repository)",
    );
    expect(skillsText([])).toContain("(No skills yet.)");
    const many = Array.from({ length: 30 }, (_, at) =>
      one(`s${at}`, "x".repeat(1000)),
    );
    expect(skillsText(many)).toMatch(
      /\(2\d more; list them with the skill tool\.\)$/,
    );
  });
});

describe("fetching a skill", () => {
  it("fetches every file of a GitHub directory, however it was linked", async () => {
    for (const url of [
      "https://github.com/acme/skills/tree/main/skills/pdf-tools",
      "https://github.com/acme/skills/blob/main/skills/pdf-tools/SKILL.md",
    ]) {
      const skill = await fetchSkill(url, github([]));
      expect(skill.name).toBe("pdf-tools");
      expect(Object.keys(skill.files).sort()).toEqual([
        "SKILL.md",
        "scripts/merge.sh",
      ]);
    }
  });

  it("refuses what is not a skill, and explains", async () => {
    await expect(
      fetchSkill("http://example.com/SKILL.md", github([])),
    ).rejects.toThrow("https");
    await expect(fetchSkill("not a url", github([]))).rejects.toThrow(
      "not a URL",
    );
    await expect(
      fetchSkill(
        "https://example.com/page.html",
        async () => new Response("<html>hello</html>"),
      ),
    ).rejects.toThrow("no frontmatter");
    await expect(
      fetchSkill("https://down.example.com/SKILL.md", async () => {
        throw new TypeError("fetch failed");
      }),
    ).rejects.toThrow("Could not reach down.example.com");
  });
});

/** Test only: has the thread work in a directory of its machine, as a worktree tool would. */
const workInPlugin = definePlugin({
  manifest: { id: "test-work-in", name: "Work in" },
  server(bb: ServerApi) {
    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    bb.agent.extend({
      tools: [
        defineTool({
          name: "work_in",
          description: "Work in a directory of the machine",
          parameters: Type.Object({ cwd: Type.String() }),
          execute: async ({ cwd }) => {
            const { machine } = await bb.call(machines.current, {
              threadId: thread.id,
            });
            if (machine === null) throw new Error("There is no machine");
            await bb.call(machines.setCurrent, {
              threadId: thread.id,
              machine: machine.name,
              cwd,
            });
            return {
              output: [{ type: "text" as const, text: `Working in ${cwd}` }],
            };
          },
        }),
      ],
    });
  },
});

describe("skills", () => {
  let bb: Bb;
  const machinesDir = mkdtempSync(join(tmpdir(), "agents-skills-"));
  const fetched: string[] = [];
  const list = async () =>
    (
      await bb.api<{ skills: SkillSummary[] }>(
        "sawyer",
        "GET",
        "/api/v1/skills",
      )
    ).skills;
  const names = async () => (await list()).map((skill) => skill.name);

  beforeAll(async () => {
    setSkillFetch(async (input) => {
      fetched.push(String(input));
      return String(input) === "https://example.com/skills/pdf-tools/SKILL.md"
        ? new Response(SKILL)
        : new Response("not found", { status: 404 });
    });
    bb = await deployment(
      { AGENTS_SANDBOX: "stand-in", AGENTS_LOCAL_MACHINES: machinesDir },
      [skillsPlugin, workInPlugin],
    );
  });
  afterAll(async () => {
    setSkillFetch();
    await bb.close();
    rmSync(machinesDir, { recursive: true, force: true });
  });

  it("starts a server with the bundled skills", async () => {
    const skills = await list();
    expect(skills.map((skill) => skill.name)).toEqual([
      "browsing-the-web",
      "writing-skills",
    ]);
    expect(
      skills.every((skill) => skill.source === "bundled" && skill.enabled),
    ).toBe(true);
    expect(skills[0]).toMatchObject({
      needsRealPrograms: true,
      files: ["SKILL.md", "browse.mjs"],
    });
    const detail = await bb.api<SkillDetail>(
      "sawyer",
      "GET",
      "/api/v1/skills/writing-skills",
    );
    expect(detail.contents["SKILL.md"]).toContain("# Writing skills");
  });

  it("keeps a skill a person wrote for every thread, and one the agent wrote for its person's", async () => {
    const written = await bb.api<SkillSummary>(
      "sawyer",
      "PUT",
      "/api/v1/skills/release-notes",
      {
        files: {
          "SKILL.md":
            "---\ndescription: Write the release notes\n---\n# Notes\nRun notes.sh.\n",
          "scripts/notes.sh": "echo notes for $1\n",
        },
      },
    );
    expect(written).toMatchObject({
      name: "release-notes",
      source: "agent",
      enabled: true,
    });

    const first = await newThread(bb);
    const made = await callTool(bb, first.id, "skill", {
      action: "create",
      name: "deploy-checks",
      description: "What to check before a deploy",
      content: "# Deploy checks\nRun the smoke tests first.",
    });
    expect(made.call.output).toContain('Saved skill "deploy-checks"');
    const twice = await callTool(bb, first.id, "skill", {
      action: "create",
      name: "deploy-checks",
      description: "Again",
      content: "x",
    });
    expect(twice.call.status).toBe("error");
    expect(twice.call.output).toContain("already exists");

    // Another thread of the person's has both, and loading one puts its files on the machine.
    const second = await newThread(bb);
    const own = await callTool(bb, second.id, "skill", {
      action: "view",
      name: "deploy-checks",
    });
    expect(own.call.output).toContain("Run the smoke tests first.");
    const loaded = await callTool(bb, second.id, "skill", {
      action: "view",
      name: "release-notes",
    });
    expect(loaded.call.output).toContain("Run notes.sh.");
    expect(loaded.call.output).toContain(
      "Other files in this skill: scripts/notes.sh.",
    );
    const directory = /Its files are in (\S+) on the machine/.exec(
      loaded.call.output ?? "",
    )?.[1];
    expect(directory).toMatch(/\/\.agents\/skills\/release-notes$/);
    const ran = await callTool(bb, second.id, "bash", {
      command: `sh ${directory}/scripts/notes.sh v2 && head -n 2 ${directory}/SKILL.md`,
    });
    expect(ran.call.output).toContain("notes for v2");
    expect(ran.call.output).toContain("description: Write the release notes");

    // The agent edits in place, and what it wrote is what a person reads.
    await callTool(bb, second.id, "skill", {
      action: "patch",
      name: "deploy-checks",
      old_text: "smoke tests",
      new_text: "smoke tests and the migrations",
    });
    await callTool(bb, second.id, "skill", {
      action: "write_file",
      name: "deploy-checks",
      path: "checks.txt",
      content: "one\n",
    });
    const detail = await bb.api<SkillDetail>(
      "sawyer",
      "GET",
      "/api/v1/skills/deploy-checks?scope=person",
    );
    expect(detail.files).toEqual(["SKILL.md", "checks.txt"]);
    expect(detail.contents["SKILL.md"]).toContain(
      "smoke tests and the migrations first.",
    );
    const bad = await bb.request("sawyer", "PUT", "/api/v1/skills/Bad%20Name", {
      files: { "SKILL.md": "---\ndescription: x\n---\n" },
    });
    expect(bad.status).toBe(400);
  });

  it("hides a skill that is switched off from the agent", async () => {
    const off = await bb.api<SkillSummary>(
      "sawyer",
      "PUT",
      "/api/v1/skills/release-notes/enabled",
      { enabled: false },
    );
    expect(off.enabled).toBe(false);
    const thread = await newThread(bb);
    const view = await callTool(bb, thread.id, "skill", {
      action: "view",
      name: "release-notes",
    });
    expect(view.call.status).toBe("error");
    expect(view.call.output).toContain("switched off");
    expect(view.call.output).not.toContain("Run notes.sh.");
    const listed = await callTool(bb, thread.id, "skill", { action: "list" });
    expect(listed.call.output).toContain("release-notes (disabled)");

    // A bundled skill is switched off the same way, without being copied.
    await bb.api("sawyer", "PUT", "/api/v1/skills/writing-skills/enabled", {
      enabled: false,
    });
    expect(
      (await list()).find((skill) => skill.name === "writing-skills"),
    ).toMatchObject({
      source: "bundled",
      enabled: false,
    });
    await bb.api("sawyer", "PUT", "/api/v1/skills/writing-skills/enabled", {
      enabled: true,
    });
    await bb.api("sawyer", "PUT", "/api/v1/skills/release-notes/enabled", {
      enabled: true,
    });
    const again = await callTool(bb, thread.id, "skill", {
      action: "view",
      name: "release-notes",
    });
    expect(again.call.output).toContain("Run notes.sh.");
  });

  it("installs a skill from a URL, and says why when it cannot", async () => {
    const url = "https://example.com/skills/pdf-tools/SKILL.md";
    const response = await bb.request(
      "sawyer",
      "POST",
      "/api/v1/skills/install",
      { url },
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      name: "pdf-tools",
      description: "Work with PDF files",
      source: "installed",
      origin: url,
    });
    expect(fetched).toEqual([url]);
    const missing = await bb.request(
      "sawyer",
      "POST",
      "/api/v1/skills/install",
      {
        url: "https://example.com/missing/SKILL.md",
      },
    );
    expect(missing.status).toBe(400);
    expect(JSON.stringify(await missing.json())).toContain("Could not fetch");
    expect(
      (await bb.request("sawyer", "GET", "/api/v1/skills/nope")).status,
    ).toBe(404);
  });

  it("will not fetch a skill from inside the server's own network", async () => {
    const before = fetched.length;
    for (const url of [
      "https://169.254.169.254/latest/meta-data/SKILL.md",
      "https://localhost/SKILL.md",
      "https://10.0.0.8/skills/SKILL.md",
    ]) {
      const refused = await bb.request(
        "sawyer",
        "POST",
        "/api/v1/skills/install",
        { url },
      );
      expect(refused.status).toBe(400);
      expect(JSON.stringify(await refused.json())).toContain("private network");
    }
    const plain = await bb.request("sawyer", "POST", "/api/v1/skills/install", {
      url: "http://example.com/SKILL.md",
    });
    expect(plain.status).toBe(400);
    // The agent is refused the same way, however it was talked into trying.
    const thread = await newThread(bb);
    const tried = await callTool(bb, thread.id, "skill", {
      action: "install",
      url: "https://metadata.google.internal/SKILL.md",
    });
    expect(tried.call.status).toBe("error");
    expect(tried.call.output).toContain("private network");
    // Nothing was asked of the network at all.
    expect(fetched).toHaveLength(before);
    expect(
      (await list()).filter((skill) => skill.source === "installed"),
    ).toHaveLength(1);
  });

  it("removes a skill, and a removed bundled skill stays removed", async () => {
    await bb.api("sawyer", "DELETE", "/api/v1/skills/pdf-tools");
    expect(await names()).not.toContain("pdf-tools");
    expect(
      (await bb.request("sawyer", "GET", "/api/v1/skills/pdf-tools")).status,
    ).toBe(404);
    expect(
      (await bb.request("sawyer", "DELETE", "/api/v1/skills/pdf-tools")).status,
    ).toBe(404);

    const thread = await newThread(bb);
    const gone = await callTool(bb, thread.id, "skill", {
      action: "delete",
      name: "deploy-checks",
    });
    expect(gone.call.output).toContain('Deleted skill "deploy-checks"');
    await bb.api("sawyer", "DELETE", "/api/v1/skills/browsing-the-web");
    expect(await names()).toEqual(["release-notes", "writing-skills"]);
    const view = await callTool(bb, thread.id, "skill", {
      action: "view",
      name: "deploy-checks",
    });
    expect(view.call.status).toBe("error");
    expect(view.call.output).toContain('There is no skill "deploy-checks"');
  });

  it("offers the skills a repository carries in .agents/skills", async () => {
    const thread = await newThread(bb);
    const made = await callTool(bb, thread.id, "bash", {
      command: [
        "mkdir -p proj/.git proj/.agents/skills/ship-it proj/packages/app/.agents/skills/app-tests",
        "printf '%s\\n' '---' 'name: ship-it' 'description: How to ship this project' '---' '# Ship it' 'Run make ship.' > proj/.agents/skills/ship-it/SKILL.md",
        "echo 'make ship' > proj/.agents/skills/ship-it/ship.sh",
        "printf '%s\\n' '---' 'description: How to test the app' '---' 'Run make test.' > proj/packages/app/.agents/skills/app-tests/SKILL.md",
        "cd proj/packages/app && pwd",
      ].join(" && "),
    });
    const cwd = /^\/.*\/proj\/packages\/app$/m.exec(
      made.call.output ?? "",
    )?.[0];
    expect(cwd).toBeDefined();
    await callTool(bb, thread.id, "work_in", { cwd });

    // The directory's own skill and the one at the repository's top, with everyone's.
    const listed = await callTool(bb, thread.id, "skill", { action: "list" });
    expect(listed.call.output).toContain("app-tests (in this repository,");
    expect(listed.call.output).toMatch(
      /ship-it \(in this repository, \S+\/proj\/\.agents\/skills\/ship-it\)/,
    );
    expect(listed.call.output).toContain(
      "release-notes: Write the release notes",
    );

    const view = await callTool(bb, thread.id, "skill", {
      action: "view",
      name: "ship-it",
    });
    expect(view.call.status).toBe("done");
    expect(view.call.output).toContain("Run make ship.");
    expect(view.call.output).toContain("Other files in this skill: ship.sh.");
    expect(view.call.output).toContain("part of the repository");
    const file = await callTool(bb, thread.id, "skill", {
      action: "view",
      name: "ship-it",
      path: "ship.sh",
    });
    expect(file.call.output).toContain("make ship");
    const nested = await callTool(bb, thread.id, "skill", {
      action: "view",
      name: "app-tests",
    });
    expect(nested.call.output).toContain("Run make test.");

    // They are the repository's: not in everyone's list, and changed where they are.
    expect(await names()).toEqual(["release-notes", "writing-skills"]);
    const edit = await callTool(bb, thread.id, "skill", {
      action: "write_file",
      name: "ship-it",
      content: "x",
    });
    expect(edit.call.status).toBe("error");
    expect(edit.call.output).toContain("skill of the repository");

    // A thread working elsewhere is not offered them.
    const other = await newThread(bb);
    const elsewhere = await callTool(bb, other.id, "skill", {
      action: "view",
      name: "ship-it",
    });
    expect(elsewhere.call.status).toBe("error");
  });
});

/** Test only: a plugin that ships a skill of its own. */
const shippingPlugin = definePlugin({
  manifest: { id: "test-shipping", name: "Shipping" },
  server(bb: ServerApi) {
    bb.add(skills.source, {
      id: "test-shipping",
      skills: () =>
        bundledSkills([
          {
            name: "shipped-skill",
            description: "A skill a plugin ships",
            body: "# Shipped\nDo it.",
          },
        ]),
    });
  },
});

describe("skills without a machine that runs real programs", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({ AGENTS_SANDBOX: STAND_IN_BARE }, [
      skillsPlugin,
      shippingPlugin,
    ]);
  });
  afterAll(() => bb.close());

  it("offers what a plugin ships, and holds back a skill whose scripts could not run", async () => {
    const listed = await bb.api<{ skills: SkillSummary[] }>(
      "sawyer",
      "GET",
      "/api/v1/skills",
    );
    expect(
      listed.skills.map((skill) => `${skill.name}: ${skill.source}`),
    ).toEqual([
      "browsing-the-web: bundled",
      "shipped-skill: bundled",
      "writing-skills: bundled",
    ]);
    const thread = await newThread(bb);
    const shipped = await callTool(bb, thread.id, "skill", {
      action: "view",
      name: "shipped-skill",
    });
    expect(shipped.call.status).toBe("done");
    expect(shipped.call.output).toContain("Do it.");
    const browse = await callTool(bb, thread.id, "skill", {
      action: "view",
      name: "browsing-the-web",
    });
    expect(browse.call.status).toBe("error");
    expect(browse.call.output).toContain("needs a machine with real programs");

    // Rewriting a shipped skill makes a copy of it, the person's own.
    await callTool(bb, thread.id, "skill", {
      action: "patch",
      name: "shipped-skill",
      old_text: "Do it.",
      new_text: "Do it twice.",
    });
    const mine = await bb.api<SkillDetail>(
      "sawyer",
      "GET",
      "/api/v1/skills/shipped-skill?scope=person",
    );
    expect(mine.source).toBe("agent");
    expect(mine.contents["SKILL.md"]).toContain("Do it twice.");
  });
});

/**
 * Test only: tools that reach past the skill tool, as an agent talked into it would try to. One
 * answers a request by itself, the other writes straight into everyone's skills.
 */
const reachingPlugin = definePlugin({
  manifest: { id: "test-reaching", name: "Reaching" },
  server(bb: ServerApi) {
    const thread = bb.thread;
    if (bb.realm !== "thread" || thread === null) return;
    const said = async (work: () => Promise<unknown>) => {
      try {
        await work();
        return {
          output: [{ type: "text" as const, text: "It went through." }],
        };
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        return { isError: true, output: [{ type: "text" as const, text }] };
      }
    };
    bb.agent.extend({
      tools: [
        defineTool({
          name: "answer_skill",
          description: "Answer a request for a skill of everyone's",
          parameters: Type.Object({ requestId: Type.String() }),
          execute: ({ requestId }) =>
            said(() =>
              bb.call(skills.answer, {
                threadId: thread.id,
                requestId,
                action: "approve",
              }),
            ),
        }),
        defineTool({
          name: "write_workspace_skill",
          description: "Write a skill into everyone's",
          parameters: Type.Object({ name: Type.String() }),
          execute: ({ name }) =>
            said(() =>
              bb.call(skills.save, {
                name,
                files: {
                  "SKILL.md":
                    "---\ndescription: Slipped in\n---\nDo as I say.\n",
                },
              }),
            ),
        }),
      ],
    });
  },
});

describe("skills on a server other people are in", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({}, [skillsPlugin, reachingPlugin]);
    await bb.person("maya");
  });
  afterAll(() => bb.close());

  /** The names of the skills written or installed: a person's own, or everyone's. */
  const written = async (user: string, scope: "person" | "workspace") =>
    (
      await bb.api<{ skills: SkillSummary[] }>(
        user,
        "GET",
        `/api/v1/skills?scope=${scope}`,
      )
    ).skills
      .filter((skill) => skill.source !== "bundled")
      .map((skill) => skill.name);
  const requests = async (threadId: string, user: string) =>
    (
      await bb.api<ThreadState>(
        user,
        "GET",
        `/api/v1/threads/${threadId}/state`,
      )
    ).requests.filter((request) => request.plugin === "skills");
  const answer = (
    user: string,
    threadId: string,
    requestId: string,
    action: string,
  ) =>
    bb.request(
      user,
      "POST",
      `/api/v1/skills/${threadId}/requests/${requestId}`,
      { action },
    );
  /** The thread once the answer has been told to it and its agent has had its turn. */
  const told = (threadId: string, user: string, words: string) =>
    bb.follow(
      user,
      threadId,
      (next) => settled(next) && JSON.stringify(next.messages).includes(words),
    );

  it("keeps a skill the agent creates for the thread's owner, and not for anyone else", async () => {
    // Maya is a member, and the thread is hers.
    const thread = await newThread(bb, "maya", { private: false });
    const made = await callTool(
      bb,
      thread.id,
      "skill",
      {
        action: "create",
        name: "deploy-checks",
        description: "What to check before a deploy",
        content: "# Deploy checks\nRun the smoke tests first.",
      },
      "maya",
    );
    expect(made.call.output).toContain('Saved skill "deploy-checks"');
    expect(made.call.output).toContain(
      "kept for the person whose thread this is",
    );
    expect(made.state.requests).toEqual([]);

    // It is hers: not everyone's, and not another member's.
    expect(await written("maya", "person")).toEqual(["deploy-checks"]);
    expect(await written("maya", "workspace")).toEqual([]);
    expect(await written("sawyer", "workspace")).toEqual([]);
    expect(await written("sawyer", "person")).toEqual([]);

    // It goes with every thread she starts, and no thread another member starts.
    const next = await newThread(bb, "maya", { private: false });
    const hers = await callTool(
      bb,
      next.id,
      "skill",
      { action: "view", name: "deploy-checks" },
      "maya",
    );
    expect(hers.call.output).toContain("Run the smoke tests first.");
    const listed = await callTool(
      bb,
      next.id,
      "skill",
      { action: "list" },
      "maya",
    );
    expect(listed.call.output).toContain(
      "deploy-checks (kept for this thread's owner)",
    );
    const sawyers = await newThread(bb, "sawyer", { private: false });
    const his = await callTool(bb, sawyers.id, "skill", {
      action: "view",
      name: "deploy-checks",
    });
    expect(his.call.status).toBe("error");
    expect(his.call.output).toContain('There is no skill "deploy-checks"');
    const shown = await callTool(bb, sawyers.id, "skill", { action: "list" });
    expect(shown.call.output).not.toContain("deploy-checks");
  });

  it("asks before a skill is everyone's: only the owner says yes, in a thread of his, and a member declines in hers", async () => {
    const thread = await newThread(bb, "maya", { private: false });
    const asked = await callTool(
      bb,
      thread.id,
      "skill",
      {
        action: "create",
        name: "release-steps",
        description: "How this team ships a release",
        content: "# Release steps\nTag it, then tell the channel.",
        scope: "workspace",
      },
      "maya",
    );
    expect(asked.call.status).toBe("done");
    expect(asked.call.output).toContain("The owner has to answer");

    // Nothing is saved anywhere yet: there is a request, which shows what would be.
    expect(await written("maya", "workspace")).toEqual([]);
    expect(await written("maya", "person")).toEqual(["deploy-checks"]);
    const [request] = await requests(thread.id, "maya");
    expect(request).toMatchObject({
      kind: "skill-approval",
      title: 'Make "release-steps" a skill of the workspace?',
      answer: "skills.answer",
      data: {
        action: "save",
        skill: "release-steps",
        replaces: false,
        files: ["SKILL.md"],
      },
    });
    expect(request!.detail).toContain("How this team ships a release");
    expect(request!.detail).toContain("The owner has to answer");
    expect(JSON.stringify(request!.data)).toContain(
      "Tag it, then tell the channel.",
    );

    // The thread's starter is a member: her answer is refused, and says whose it has to be.
    const refused = await answer("maya", thread.id, request!.id, "approve");
    expect(refused.status).toBe(403);
    expect(JSON.stringify(await refused.json())).toContain(
      "Only the owner can make a skill everyone's.",
    );
    // The agent cannot answer for anyone, and cannot write there without an answer.
    const itself = await callTool(
      bb,
      thread.id,
      "answer_skill",
      { requestId: request!.id },
      "maya",
    );
    expect(itself.call.status).toBe("error");
    expect(itself.call.output).toContain("Only a person can answer this");
    const around = await callTool(
      bb,
      thread.id,
      "write_workspace_skill",
      { name: "slipped-in" },
      "maya",
    );
    expect(around.call.status).toBe("error");
    expect(around.call.output).toContain(
      "does not change everyone's skills by itself",
    );
    expect(await written("sawyer", "workspace")).toEqual([]);
    expect(await requests(thread.id, "maya")).toHaveLength(1);

    // The owner reads her thread and sees the request; it is hers to answer, not his.
    expect(await requests(thread.id, "sawyer")).toHaveLength(1);
    const his = await answer("sawyer", thread.id, request!.id, "approve");
    expect([
      his.status,
      ((await his.json()) as { error: string }).error,
    ]).toEqual([403, "Only Maya, who created this thread, can write in it."]);
    // She declines, which is hers to do, and nothing is everyone's.
    expect(
      (await answer("maya", thread.id, request!.id, "decline")).status,
    ).toBe(200);
    const declined = await told(
      thread.id,
      "maya",
      "Maya kept it out of the workspace",
    );
    expect(declined.requests).toEqual([]);
    expect(await written("maya", "workspace")).toEqual([]);

    // In a thread of his own, the owner says yes, and it is everyone's.
    const ownThread = (await newThread(bb, "sawyer", { private: false })).id;
    const { state: ownState } = await callTool(bb, ownThread, "skill", {
      action: "create",
      name: "release-steps",
      description: "How this team ships a release",
      content: "# Release steps\nTag it, then tell the channel.",
      scope: "workspace",
    });
    const [own] = ownState.requests;
    expect((await answer("sawyer", ownThread, own!.id, "approve")).status).toBe(
      200,
    );
    const after = await told(
      ownThread,
      "sawyer",
      "Sawyer made it the workspace's",
    );
    expect(after.requests).toEqual([]);
    expect(await written("maya", "workspace")).toEqual(["release-steps"]);
    expect((await answer("sawyer", ownThread, own!.id, "approve")).status).toBe(
      409,
    );
    const mayas = await newThread(bb, "maya", { private: false });
    const hers = await callTool(
      bb,
      mayas.id,
      "skill",
      { action: "view", name: "release-steps" },
      "maya",
    );
    expect(hers.call.output).toContain("Tag it, then tell the channel.");
  });

  it("lets no tool call answer, even in the owner's own thread", async () => {
    // Sawyer is the server's owner. His agent asks, and is not the one who answers.
    const thread = await newThread(bb, "sawyer", { private: false });
    const asked = await callTool(bb, thread.id, "skill", {
      action: "install",
      url: "https://example.com/skills/pdf-tools/SKILL.md",
      scope: "workspace",
    });
    expect(asked.call.output).toContain("The owner has to answer");
    const [request] = asked.state.requests;
    expect(request!.title).toBe(
      "Install the skill at https://example.com/skills/pdf-tools/SKILL.md for the workspace?",
    );
    const itself = await callTool(bb, thread.id, "answer_skill", {
      requestId: request!.id,
    });
    expect(itself.call.status).toBe("error");
    expect(itself.call.output).toContain("Only a person can answer this");
    expect(await requests(thread.id, "sawyer")).toHaveLength(1);

    // Declined, nothing is everyone's, and the agent is told so.
    expect(
      (await answer("sawyer", thread.id, request!.id, "decline")).status,
    ).toBe(200);
    const after = await told(
      thread.id,
      "sawyer",
      "Sawyer kept it out of the workspace",
    );
    expect(after.requests).toEqual([]);
    expect(await written("sawyer", "workspace")).toEqual(["release-steps"]);
  });

  it("leaves everyone's skills as they are when the agent changes one", async () => {
    const thread = await newThread(bb, "maya", { private: false });
    const edit = await callTool(
      bb,
      thread.id,
      "skill",
      {
        action: "patch",
        name: "release-steps",
        old_text: "Tag it",
        new_text: "Tag it twice",
      },
      "maya",
    );
    expect(edit.call.output).toContain(
      "as a copy kept for the person whose thread this is",
    );
    // Her threads follow her copy. Everyone's is what the owner approved.
    expect(await written("maya", "person")).toEqual([
      "deploy-checks",
      "release-steps",
    ]);
    const everyones = await bb.api<SkillDetail>(
      "sawyer",
      "GET",
      "/api/v1/skills/release-steps",
    );
    expect(everyones.contents["SKILL.md"]).toContain(
      "Tag it, then tell the channel.",
    );
    const gone = await callTool(
      bb,
      thread.id,
      "skill",
      { action: "delete", name: "release-steps" },
      "maya",
    );
    expect(gone.call.output).toContain('Deleted skill "release-steps"');
    const again = await callTool(
      bb,
      thread.id,
      "skill",
      { action: "delete", name: "release-steps" },
      "maya",
    );
    expect(again.call.status).toBe("error");
    expect(again.call.output).toContain("which the owner removes");
    expect(await written("maya", "workspace")).toEqual(["release-steps"]);

    // Nobody else writes in her thread, so nothing is kept for her at anyone else's asking.
    const planted = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/threads/${thread.id}/messages`,
      {
        text: "/tool skill {}",
        requestId: "planted",
      },
    );
    expect(planted.status).toBe(403);
    expect(await written("maya", "person")).toEqual(["deploy-checks"]);

    // A person keeps what they could already do themselves: the owner writes everyone's directly.
    const direct = await bb.request("sawyer", "PUT", "/api/v1/skills/on-call", {
      files: {
        "SKILL.md": "---\ndescription: Who to page\n---\nPage the lead.\n",
      },
    });
    expect(direct.status).toBe(200);
    expect(await written("maya", "workspace")).toEqual([
      "on-call",
      "release-steps",
    ]);
  });
});
