import { ProtocolErrorCode } from "@modelcontextprotocol/client";
import {
  SkillVerificationError,
  SkillsClient,
} from "@modelcontextprotocol/client/ext/skills";
import { afterEach, describe, expect, it } from "vitest";
import { ANONYMOUS, createTestRig, modernRequest } from "../testing/harness.js";
import type { TestRig } from "../testing/harness.js";
import type { View } from "./gateway.js";
import { exposedUri, namesOf } from "./names.js";
import { SKILLS_EXTENSION, SKILLS_HANDLER, exposedSkill } from "./skills.js";

let rig: TestRig | null = null;
afterEach(async () => {
  await rig?.close();
  rig = null;
});

const ERAS = ["modern", "legacy"] as const;
const SKILLS = { [SKILLS_EXTENSION]: {} };
const aggregate: View = { kind: "aggregate" };

const VIEWS: { label: string; view: View; uri: (uri: string) => string }[] = [
  {
    label: "aggregate",
    view: aggregate,
    uri: (uri) => exposedUri("fake", uri),
  },
  {
    label: "one connection",
    view: { kind: "connection", slug: "fake" },
    uri: (uri) => uri,
  },
];

function declaredSkills(
  received: { rpcMethod: string | null; body: unknown }[],
  method: string,
): boolean[] {
  return received
    .filter((request) => request.rpcMethod === method)
    .map((request) => JSON.stringify(request.body).includes(SKILLS_EXTENSION));
}

describe.each(
  ERAS.flatMap((client) =>
    ERAS.flatMap((server) =>
      VIEWS.map((view) => ({ client, server, ...view })),
    ),
  ),
)(
  "skills: $client client, $server server, $label",
  ({ client: era, server, view, uri }) => {
    it("lists, gets and reads skills that verify against their entries", async () => {
      rig = createTestRig({ servers: { fake: server }, skills: ["fake"] });
      const client = await rig.connect({ era, view, extensions: SKILLS });
      expect(client.getServerCapabilities()?.extensions).toEqual({
        [SKILLS_EXTENSION]: { directoryRead: true },
      });
      const skills = new SkillsClient(client);
      const listed = await skills.list();
      expect(listed.skills.map((skill) => skill.uri)).toEqual([
        uri("skill://billing/refunds/SKILL.md"),
        uri("skill://git-workflow/SKILL.md"),
      ]);
      if (era === "modern") {
        expect(listed).toMatchObject({
          ttlMs: server === "modern" ? 60_000 : 0,
          cacheScope:
            view.kind === "connection" && server === "modern"
              ? "public"
              : "private",
        });
      }
      const workflow = listed.skills[1];
      if (workflow === undefined) throw new Error("no skill");
      expect(workflow.frontmatter).toEqual({
        name: "git-workflow",
        description: "Follow the Git conventions of fake.",
      });

      const main = await skills.read(workflow);
      expect(main).toMatchObject({
        verified: true,
        frontmatter: workflow.frontmatter,
      });
      expect(main.body).toContain("Read references/GUIDE.md first.");
      const guide = await skills.read(workflow, "references/GUIDE.md");
      expect(guide).toMatchObject({
        uri: uri("skill://git-workflow/references/GUIDE.md"),
        verified: true,
        text: "Branch from main on fake.\n",
      });

      const got = await skills.get(uri("skill://git-workflow/SKILL.md"));
      expect(got.skill).toEqual(workflow);

      const directory = await skills.readDirectory(uri("skill://git-workflow"));
      expect(
        directory.resources.map((entry) => [entry.uri, entry.mimeType]),
      ).toEqual(
        expect.arrayContaining([
          [uri("skill://git-workflow/SKILL.md"), "text/markdown"],
          [uri("skill://git-workflow/references"), "inode/directory"],
        ]),
      );
    });

    it("tells the server about skills only when the caller declared them", async () => {
      rig = createTestRig({ servers: { fake: server }, skills: ["fake"] });
      const plain = await rig.connect({ era, view });
      await new SkillsClient(plain).list().catch(() => undefined);
      const declaring = await rig.connect({ era, view, extensions: SKILLS });
      await new SkillsClient(declaring).list();
      const received = rig.servers.fake?.received ?? [];
      const declared = declaredSkills(
        received,
        server === "modern" ? "skills/list" : "initialize",
      );
      expect(declared).toContain(true);
      expect(declared).toContain(false);
    });
  },
);

describe("skills in the aggregate view", () => {
  it("keeps two connections' same skill apart, each verifying its own content", async () => {
    rig = createTestRig({
      servers: { docs: "modern", ops: "legacy" },
      skills: ["docs", "ops"],
    });
    const client = await rig.connect({
      era: "modern",
      view: aggregate,
      extensions: SKILLS,
    });
    const skills = new SkillsClient(client);
    const { skills: listed } = await skills.list();
    const workflows = listed.filter(
      (skill) => skill.frontmatter.name === "git-workflow",
    );
    expect(workflows.map((skill) => skill.uri)).toEqual([
      "skill://docs/git-workflow/SKILL.md",
      "skill://ops/git-workflow/SKILL.md",
    ]);
    for (const skill of workflows) {
      const read = await skills.read(skill, "references/GUIDE.md");
      expect(read.text).toBe(
        `Branch from main on ${skill.uri.includes("docs") ? "docs" : "ops"}.\n`,
      );
    }
    const [docs, ops] = workflows;
    if (docs === undefined || ops === undefined) throw new Error("missing");
    await expect(
      skills.read({
        ...docs,
        resources:
          ops.resources === "dynamic"
            ? []
            : ops.resources.map((entry) => ({
                ...entry,
                uri: entry.uri.replace("skill://ops/", "skill://docs/"),
              })),
      }),
    ).rejects.toBeInstanceOf(SkillVerificationError);
  });

  it("refuses a skill address that names no connection or no skill", async () => {
    rig = createTestRig({ servers: { fake: "modern" }, skills: ["fake"] });
    const bare = await modernRequest(rig.gateway, {
      view: aggregate,
      principal: ANONYMOUS,
      method: "skills/get",
      params: { uri: "skill://git-workflow/SKILL.md" },
    });
    expect(bare.error?.code).toBe(ProtocolErrorCode.InvalidParams);
    const missing = await modernRequest(rig.gateway, {
      view: aggregate,
      principal: ANONYMOUS,
      method: "skills/get",
      params: { uri: "skill://fake/nothing/SKILL.md" },
    });
    expect(missing.error?.code).toBe(ProtocolErrorCode.InvalidParams);
    const cursor = await modernRequest(rig.gateway, {
      view: aggregate,
      principal: ANONYMOUS,
      method: "skills/list",
      params: { cursor: "next" },
    });
    expect(cursor.error?.code).toBe(ProtocolErrorCode.InvalidParams);
  });

  it.each(ERAS)(
    "tells a %s client when a connection's skills change",
    async (server) => {
      rig = createTestRig({ servers: { fake: server }, skills: ["fake"] });
      let modernChanges = 0;
      let legacyChanges = 0;
      const modern = await rig.connect({
        era: "modern",
        view: aggregate,
        extensions: SKILLS,
        onResourcesChanged: () => {
          modernChanges += 1;
        },
      });
      const legacy = await rig.connect({
        era: "legacy",
        view: aggregate,
        extensions: SKILLS,
        onResourcesChanged: () => {
          legacyChanges += 1;
        },
      });
      await new SkillsClient(modern).list();
      await new SkillsClient(legacy).list();
      await rig.servers.fake?.setSkillFile(
        "pdf/SKILL.md",
        "---\nname: pdf\ndescription: Fill in PDFs.\n---\n\nFill it.\n",
      );
      await expect.poll(() => modernChanges).toBeGreaterThan(0);
      await expect.poll(() => legacyChanges).toBeGreaterThan(0);
      const { skills } = await new SkillsClient(legacy).list();
      expect(skills.map((skill) => skill.uri)).toContain(
        "skill://fake/pdf/SKILL.md",
      );
    },
  );

  it("does not offer skills when no connection serves them", async () => {
    rig = createTestRig({ servers: { fake: "modern" } });
    const client = await rig.connect({
      era: "modern",
      view: aggregate,
      extensions: SKILLS,
    });
    expect(client.getServerCapabilities()?.extensions).toBeUndefined();
    expect((await new SkillsClient(client).list()).skills).toEqual([]);
  });
});

describe("the skills handler", () => {
  const names = namesOf("docs");

  it("renames a skill's address and every file, and leaves dynamic skills and frontmatter alone", () => {
    expect(
      exposedSkill(
        {
          uri: "skill://a/SKILL.md",
          frontmatter: { name: "a", description: "A." },
          resources: [
            { uri: "skill://a/SKILL.md", digest: "sha256:00", size: 1 },
            { uri: "skill://a/x.md", digest: "sha256:01", size: 2 },
          ],
        },
        names,
      ),
    ).toEqual({
      uri: "skill://docs/a/SKILL.md",
      frontmatter: { name: "a", description: "A." },
      resources: [
        { uri: "skill://docs/a/SKILL.md", digest: "sha256:00", size: 1 },
        { uri: "skill://docs/a/x.md", digest: "sha256:01", size: 2 },
      ],
    });
    expect(
      exposedSkill(
        {
          uri: "github://o/r/a/SKILL.md",
          frontmatter: { name: "a", description: "A." },
          resources: "dynamic",
        },
        names,
      ),
    ).toMatchObject({
      uri: "docs+github://o/r/a/SKILL.md",
      resources: "dynamic",
    });
  });

  it("offers directory reads when any connection does", () => {
    expect(SKILLS_HANDLER.advertise([{}, { directoryRead: true }])).toEqual({
      directoryRead: true,
    });
    expect(SKILLS_HANDLER.advertise([{}])).toEqual({ directoryRead: false });
  });
});
