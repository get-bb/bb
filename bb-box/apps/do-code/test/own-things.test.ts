/**
 * What a person keeps for themselves and what the server keeps for everyone, through a real
 * platform (bb box's slice 5): memory, skills and usage. Ada is the owner, Bea a member. A
 * person's own memory and skills are theirs alone; the server's are everyone's; what only the
 * owner may change says so when a member tries.
 */
import type { MemberEvent, ThreadState } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { cleanUp, type Person, type Running, withTwo } from "../../../platform/test/platform.ts";
import { Client, doCodeApps, echoEnv, requestId, settled, Told } from "./helpers.ts";

let platform: Running;
let ws: string;
let people: { ada: Person; bea: Person };
let ada: Client;
let bea: Client;

const SKILL = (name: string, says: string) =>
  `---\nname: ${name}\ndescription: ${says}\n---\n\n# ${name}\n\n${says}\n`;

beforeAll(async () => {
  ({ platform, workspace: ws, ...people } = await withTwo({ apps: doCodeApps(), env: echoEnv }));
  await platform.waitFor(/\[do-code\] ready/);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
});

/** The words of a refusal, which is answered `422` by name. */
const refusal = async (client: Client, op: string, input: unknown) => {
  const { status, body } = await client.call(op, input);
  expect(status).toBe(422);
  return body.error as { name: string; message: string };
};
const changed = (name: string, scope?: string) => (event: MemberEvent) =>
  event.type === "event" &&
  event.name === name &&
  (scope === undefined || (event.payload as { scope?: string }).scope === scope);

describe("memory", () => {
  test("a person's own memory is theirs alone; the server's is everyone's, and each is told only of their own", async () => {
    const hers = await Told.open(bea);
    const his = await Told.open(ada);
    const [herMark, hisMark] = [hers.mark(), his.mark()];

    await bea.ok("memory.setNotes", { scope: "person", notes: "Bea likes short answers." });
    await bea.ok("memory.setPlace", {
      scope: "person",
      name: "notes-site",
      machine: "laptop",
      path: "/home/bea/site",
    });
    expect(await bea.ok("memory.read", { scope: "person" })).toMatchObject({
      notes: "Bea likes short answers.",
      places: [{ name: "notes-site", path: "/home/bea/site" }],
    });
    // Ada's own is another.
    expect(await ada.ok("memory.read", { scope: "person" })).toMatchObject({
      notes: "",
      places: [],
    });
    await hers.next(herMark, changed("memory.changed", "person"));

    // The server's: set by the owner, read by everyone, changed a line at a time.
    await ada.ok("memory.setNotes", { notes: "Releases go out on Thursdays." });
    await ada.ok("memory.editNotes", { action: "add", content: "Format with oxfmt." });
    await bea.ok("memory.editNotes", {
      action: "replace",
      match: "Thursdays",
      content: "Releases go out on Fridays.",
    });
    expect(((await bea.ok("memory.read", {})) as { notes: string }).notes).toBe(
      "Releases go out on Fridays.\nFormat with oxfmt.",
    );
    await ada.ok("memory.setPlace", { name: "site", clone: "https://example.com/site.git" });
    await bea.ok("memory.removePlace", { name: "site" });
    expect(await ada.ok("memory.read", {})).toMatchObject({ places: [] });
    // Both are told the server's changed; Ada was never told of Bea's own.
    await his.next(hisMark, changed("memory.changed", "workspace"));
    await hers.next(herMark, changed("memory.changed", "workspace"));
    expect(his.since(hisMark).filter(changed("memory.changed", "person"))).toEqual([]);

    // Too long is refused in words.
    const long = await refusal(bea, "memory.setNotes", { notes: "x".repeat(2300) });
    expect(long.message).toMatch(/2,?200/);
  });
});

describe("skills", () => {
  test("a person's own skills are theirs; everyone's are the server's; one is installed from a site", async () => {
    await bea.ok("skills.save", {
      scope: "person",
      name: "bea-review",
      files: { "SKILL.md": SKILL("bea-review", "How Bea reviews a change.") },
    });
    const names = async (client: Client, scope?: string) =>
      (
        (await client.ok("skills.list", scope === undefined ? {} : { scope })) as {
          skills: { name: string; enabled: boolean }[];
        }
      ).skills.map((one) => one.name);
    expect(await names(bea, "person")).toContain("bea-review");
    expect(await names(ada, "person")).not.toContain("bea-review");
    expect(await names(ada)).not.toContain("bea-review");
    expect(
      (
        (await bea.ok("skills.get", { scope: "person", name: "bea-review" })) as {
          contents: Record<string, string>;
        }
      ).contents["SKILL.md"],
    ).toContain("How Bea reviews");

    // Everyone's: written, switched off and on, removed.
    await ada.ok("skills.save", {
      name: "release-notes",
      files: { "SKILL.md": SKILL("release-notes", "How to write the release notes.") },
    });
    expect(await names(bea)).toContain("release-notes");
    await ada.ok("skills.setEnabled", { name: "release-notes", enabled: false });
    expect(
      (
        (await bea.ok("skills.list", {})) as { skills: { name: string; enabled: boolean }[] }
      ).skills.find((one) => one.name === "release-notes")?.enabled,
    ).toBe(false);
    await ada.ok("skills.remove", { name: "release-notes" });
    expect(await names(bea)).not.toContain("release-notes");

    // Installing fetches from the network, over https only: said in words.
    expect(
      (await refusal(ada, "skills.install", { url: "http://example.com/SKILL.md" })).message,
    ).toBe("Skills can only be installed from https URLs.");
  });

  test("the agent asks to make a skill everyone's, and only the owner may say yes", async () => {
    const thread = (await bea.ok("threads.create", {
      text: "first words",
      requestId: requestId(),
    })) as { id: string };
    const view = await bea.follow(thread.id);
    await view.until(settled);
    const create = {
      action: "create",
      scope: "workspace",
      name: "deploy-steps",
      description: "How to deploy.",
      content: "Run the deploy.",
    };
    await bea.ok("threads.send", {
      threadId: thread.id,
      text: `/tool skill ${JSON.stringify(create)}`,
      requestId: requestId(),
    });
    const state = await view.until(
      (one: ThreadState) => settled(one) && JSON.stringify(one).includes("deploy-steps"),
    );
    // The request waits in the thread for an answer, as the page draws it.
    const asked = (state as unknown as { requests?: { id: string }[] }).requests?.find((one) =>
      JSON.stringify(one).includes("deploy-steps"),
    );
    expect(asked).toBeDefined();
    expect(
      ((await bea.ok("skills.list", {})) as { skills: { name: string }[] }).skills.map(
        (one) => one.name,
      ),
    ).not.toContain("deploy-steps");

    const answer = { threadId: thread.id, requestId: asked!.id, action: "approve" };
    expect((await refusal(bea, "skills.answer", answer)).message).toBe(
      "Only the owner can make a skill everyone's.",
    );
    await ada.ok("skills.answer", answer);
    expect(
      ((await bea.ok("skills.list", {})) as { skills: { name: string }[] }).skills.map(
        (one) => one.name,
      ),
    ).toContain("deploy-steps");
  });
});

describe("usage", () => {
  test("what was spent is read by every member, and only the owner sets the limits", async () => {
    const summary = (await bea.ok("usage.summary", {})) as {
      budget: unknown;
      limits: unknown;
      members: unknown[];
    };
    expect(summary).toHaveProperty("budget");
    expect(summary).toHaveProperty("limits");

    // Refused by the platform, by the permission the catalog gives them, which names the owner.
    for (const [op, input] of [
      ["usage.setBudget", { monthlyUsd: 5 }],
      ["usage.setLimits", { perThreadUsd: 1 }],
    ] as const) {
      const { status, body } = await bea.call(op, input);
      expect([status, body.error.message]).toEqual([
        403,
        'You need "Owner only: change what everyone shares" for this.',
      ]);
    }
    await ada.ok("usage.setBudget", { monthlyUsd: 50 });
    await ada.ok("usage.setLimits", { perRoundUsd: 2, perThreadUsd: 10 });
    expect(await bea.ok("usage.summary", {})).toMatchObject({
      budget: { monthlyUsd: 50 },
      limits: { perRoundUsd: 2, perThreadUsd: 10 },
    });
  });
});
