/**
 * What a person keeps for themselves and what the server keeps for everyone, through a real
 * platform (bb box's slice 5): memory, skills and usage. Ada is the owner, Bea a member. A
 * person's own memory and skills are theirs alone; the server's are read by everyone and
 * changed by the owner; what only the owner may change says so when a member tries. A member
 * sees what her own threads spent.
 */
import type { MemberEvent, ThreadState } from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  type Running,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import {
  Client,
  agentsApps,
  echoEnv,
  requestId,
  settled,
  Told,
} from "./helpers.ts";

let platform: Running;
let ws: string;
let people: { ada: Person; bea: Person };
let ada: Client;
let bea: Client;

const SKILL = (name: string, says: string) =>
  `---\nname: ${name}\ndescription: ${says}\n---\n\n# ${name}\n\n${says}\n`;

beforeAll(async () => {
  // A price for the echo model, which costs nothing, so that what a thread spends is counted.
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo({
    apps: agentsApps(),
    env: { ...echoEnv, AGENTS_TEST_PRICE_PER_MTOK: "1000" },
  }));
  await platform.waitFor(/\[agents\] ready/);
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
  (scope === undefined ||
    (event.payload as { scope?: string }).scope === scope);

describe("memory", () => {
  test("a person's own memory is theirs alone; the server's is everyone's, and each is told only of their own", async () => {
    const hers = await Told.open(bea);
    const his = await Told.open(ada);
    const [herMark, hisMark] = [hers.mark(), his.mark()];

    await bea.ok("memory.setNotes", {
      scope: "person",
      notes: "Bea likes short answers.",
    });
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

    // The server's: set by the owner, read by everyone, changed a line at a time, by the owner
    // alone (owner-only.test.ts has every refusal).
    await ada.ok("memory.setNotes", { notes: "Releases go out on Thursdays." });
    await ada.ok("memory.editNotes", {
      action: "add",
      content: "Format with oxfmt.",
    });
    await ada.ok("memory.editNotes", {
      action: "replace",
      match: "Thursdays",
      content: "Releases go out on Fridays.",
    });
    expect(((await bea.ok("memory.read", {})) as { notes: string }).notes).toBe(
      "Releases go out on Fridays.\nFormat with oxfmt.",
    );
    await ada.ok("memory.setPlace", {
      name: "site",
      clone: "https://example.com/site.git",
    });
    await ada.ok("memory.removePlace", { name: "site" });
    expect(await ada.ok("memory.read", {})).toMatchObject({ places: [] });
    // Both are told the server's changed; Ada was never told of Bea's own.
    await his.next(hisMark, changed("memory.changed", "workspace"));
    await hers.next(herMark, changed("memory.changed", "workspace"));
    expect(
      his.since(hisMark).filter(changed("memory.changed", "person")),
    ).toEqual([]);

    // Too long is refused in words.
    const long = await refusal(ada, "memory.setNotes", {
      notes: "x".repeat(2300),
    });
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
        (await client.ok(
          "skills.list",
          scope === undefined ? {} : { scope },
        )) as {
          skills: { name: string; enabled: boolean }[];
        }
      ).skills.map((one) => one.name);
    expect(await names(bea, "person")).toContain("bea-review");
    expect(await names(ada, "person")).not.toContain("bea-review");
    expect(await names(ada)).not.toContain("bea-review");
    expect(
      (
        (await bea.ok("skills.get", {
          scope: "person",
          name: "bea-review",
        })) as {
          contents: Record<string, string>;
        }
      ).contents["SKILL.md"],
    ).toContain("How Bea reviews");

    // Everyone's: written, switched off and on, removed.
    await ada.ok("skills.save", {
      name: "release-notes",
      files: {
        "SKILL.md": SKILL("release-notes", "How to write the release notes."),
      },
    });
    expect(await names(bea)).toContain("release-notes");
    await ada.ok("skills.setEnabled", {
      name: "release-notes",
      enabled: false,
    });
    expect(
      (
        (await bea.ok("skills.list", {})) as {
          skills: { name: string; enabled: boolean }[];
        }
      ).skills.find((one) => one.name === "release-notes")?.enabled,
    ).toBe(false);
    await ada.ok("skills.remove", { name: "release-notes" });
    expect(await names(bea)).not.toContain("release-notes");

    // Installing fetches from the network, over https only: said in words.
    expect(
      (
        await refusal(ada, "skills.install", {
          url: "http://example.com/SKILL.md",
        })
      ).message,
    ).toBe("Skills can only be installed from https URLs.");
  });

  test("the agent asks to make a skill everyone's: only the owner says yes, in a thread of theirs, and a member declines in hers", async () => {
    /** A request the agent made in a new thread of the client's, waiting for an answer. */
    const ask = async (client: Client, name: string) => {
      const thread = (await client.ok("threads.create", {
        text: "first words",
        requestId: requestId(),
      })) as { id: string };
      const view = await client.follow(thread.id);
      await view.until(settled);
      const create = {
        action: "create",
        scope: "workspace",
        name,
        description: "How to deploy.",
        content: "Run the deploy.",
      };
      await client.ok("threads.send", {
        threadId: thread.id,
        text: `/tool skill ${JSON.stringify(create)}`,
        requestId: requestId(),
      });
      const state = await view.until(
        (one: ThreadState) =>
          settled(one) && JSON.stringify(one).includes(name),
      );
      // The request waits in the thread for an answer, as the page draws it.
      const asked = (
        state as unknown as { requests?: { id: string }[] }
      ).requests?.find((one) => JSON.stringify(one).includes(name));
      expect(asked).toBeDefined();
      return { threadId: thread.id, requestId: asked!.id };
    };
    const everyones = async () =>
      (
        (await bea.ok("skills.list", {})) as { skills: { name: string }[] }
      ).skills.map((one) => one.name);

    // In Bea's thread she may not say yes. (The owner, who only reads it, answers nothing in it:
    // single-player.test.ts asks that of every operation.)
    const hers = await ask(bea, "deploy-steps");
    expect(await everyones()).not.toContain("deploy-steps");
    expect(
      (await refusal(bea, "skills.answer", { ...hers, action: "approve" }))
        .message,
    ).toBe("Only the owner can make a skill everyone's.");
    await bea.ok("skills.answer", { ...hers, action: "decline" });
    expect(await everyones()).not.toContain("deploy-steps");

    // In Ada's own thread she says yes, and it is everyone's.
    const own = await ask(ada, "release-steps");
    await ada.ok("skills.answer", { ...own, action: "approve" });
    expect(await everyones()).toContain("release-steps");
  });
});

describe("usage", () => {
  test("a member sees what her own threads spent and the server's limits, the owner everyone's, and only the owner sets the limits", async () => {
    /** A shared thread of the client's that has spent something. */
    const spent = async (client: Client) => {
      const thread = (await client.ok("threads.create", {
        text: "spend a little",
        requestId: requestId(),
      })) as { id: string };
      await (await client.follow(thread.id)).until(settled);
      return thread.id;
    };
    const adas = await spent(ada);
    const beas = await spent(bea);
    type Summary = {
      total: { cost: number };
      members: { userId: string | null; cost: number }[];
      models: unknown[];
      threads: { threadId: string }[];
      otherThreads: { cost: number };
      signIns: { personal: { cost: number }; workspace: { cost: number } };
      budget: unknown;
      limits: unknown;
    };
    const { id: beaId } = (await bea.ok("users.current", {})) as { id: string };
    const { id: adaId } = (await ada.ok("users.current", {})) as { id: string };
    const summaryOf = (client: Client) =>
      client.ok("usage.summary", {}) as Promise<Summary>;
    await waitUntil(async () => {
      const all = await summaryOf(ada);
      return [adas, beas].every((id) =>
        all.threads.some((one) => one.threadId === id),
      );
    }, 30_000);

    const hers = await summaryOf(bea);
    expect(hers.members.map((one) => one.userId)).toEqual([beaId]);
    expect(hers.threads.map((one) => one.threadId)).toContain(beas);
    // Ada's thread is shared, and Bea reads it: what it spent is still Ada's to see.
    expect(hers.threads.map((one) => one.threadId)).not.toContain(adas);
    expect(hers.total.cost).toBe(hers.members[0]!.cost);
    expect(hers.total.cost).toBeGreaterThan(0);
    expect(hers).toMatchObject({
      models: [],
      otherThreads: { cost: 0 },
      signIns: { personal: { cost: 0 }, workspace: { cost: 0 } },
    });
    expect(hers).toHaveProperty("budget");
    expect(hers).toHaveProperty("limits");

    const all = await summaryOf(ada);
    expect(all.members.map((one) => one.userId).sort()).toEqual(
      [adaId, beaId].sort(),
    );
    expect(all.threads.map((one) => one.threadId)).toEqual(
      expect.arrayContaining([adas, beas]),
    );
    expect(all.models.length).toBeGreaterThan(0);
    expect(all.total.cost).toBeGreaterThan(hers.total.cost);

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
