// What a person's page keeps across a reload (`users.kept`, `users.keep`): a frame has no storage
// of its own, so drafts and the page's own settings are kept here, for that person alone.
import {
  MAX_KEPT_BYTES,
  MAX_KEPT_KEYS,
  MAX_KEPT_VALUE_BYTES,
} from "@do-code/plugin";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDeployment, type TestDeployment } from "../src/testing.ts";

let bb: TestDeployment;

beforeAll(async () => {
  bb = await createTestDeployment();
  await bb.person("ada");
  await bb.person("bea");
});
afterAll(async () => {
  await bb.close();
});

type Kept = { items: { key: string; value: string; revision: number }[] };
const kept = (userId: string, keys?: string[]) =>
  bb.op<Kept>(userId, "users.kept", keys === undefined ? {} : { keys });
const keep = (userId: string, key: string, value: string | null) =>
  bb.op<{ revision: number }>(userId, "users.keep", { key, value });

describe("what a page keeps", () => {
  it("is kept for the person alone, numbered, and forgotten when they say", async () => {
    const first = await keep(
      "ada",
      "do-code:composer-drafts:v1",
      '{"thr_1":"half a thought"}',
    );
    const second = await keep("ada", "do-code:theme", "dark");
    expect(second.revision).toBeGreaterThan(first.revision);
    expect(await kept("ada")).toEqual({
      items: [
        {
          key: "do-code:composer-drafts:v1",
          value: '{"thr_1":"half a thought"}',
          revision: 1,
        },
        { key: "do-code:theme", value: "dark", revision: 2 },
      ],
    });
    expect(await kept("ada", ["do-code:theme", "nothing here"])).toEqual({
      items: [{ key: "do-code:theme", value: "dark", revision: 2 }],
    });
    // Bea keeps her own, and sees nothing of Ada's.
    expect(await kept("bea")).toEqual({ items: [] });
    await keep("bea", "do-code:theme", "light");
    expect((await kept("ada", ["do-code:theme"])).items[0]!.value).toBe("dark");

    const gone = await keep("ada", "do-code:theme", null);
    expect(gone.revision).toBe(3);
    expect((await kept("ada")).items.map((item) => item.key)).toEqual([
      "do-code:composer-drafts:v1",
    ]);
    // Each write is told to the person's own pages, with its key and number, and to nobody else.
    const live = bb
      .told("ada")
      .map(({ event }) => event)
      .filter((event) => event.type === "live");
    expect(live).toEqual([
      {
        type: "live",
        name: "users.kept",
        value: { key: "do-code:composer-drafts:v1", revision: 1 },
      },
      {
        type: "live",
        name: "users.kept",
        value: { key: "do-code:theme", revision: 2 },
      },
      {
        type: "live",
        name: "users.kept",
        value: { key: "do-code:theme", revision: 3 },
      },
    ]);
    expect(
      bb
        .told("bea")
        .filter(({ event }) => event.type === "live")
        .map(({ event }) => JSON.stringify(event)),
    ).toEqual([
      JSON.stringify({
        type: "live",
        name: "users.kept",
        value: { key: "do-code:theme", revision: 1 },
      }),
    ]);
  });

  it("keeps no more than its limits, counted in bytes", async () => {
    await bb.person("cy");
    // Two bytes a character: over the limit in bytes, under it in characters.
    await expect(
      keep("cy", "big", "é".repeat(MAX_KEPT_VALUE_BYTES / 2 + 1)),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await keep("cy", "big", "é".repeat(MAX_KEPT_VALUE_BYTES / 2));
    const values = Math.floor(MAX_KEPT_BYTES / MAX_KEPT_VALUE_BYTES);
    for (let index = 1; index < values; index++) {
      await keep("cy", `big-${index}`, "x".repeat(MAX_KEPT_VALUE_BYTES));
    }
    await expect(keep("cy", "one more", "x")).rejects.toMatchObject({
      code: "invalid_input",
    });
    // Writing a key again counts it once.
    await keep("cy", "big", "small now");
    await keep("cy", "one more", "x");
    for (const { key } of (await kept("cy")).items) await keep("cy", key, null);

    for (let index = 0; index < MAX_KEPT_KEYS; index++)
      await keep("cy", `k${index}`, "v");
    await expect(keep("cy", "one key too many", "v")).rejects.toMatchObject({
      code: "invalid_input",
    });
    await keep("cy", "k0", "again");
  });

  it("goes with a member the platform removed", async () => {
    await bb.person("dee");
    await keep("dee", "do-code:prompt-stash:v2", "for later");
    await bb.remove("dee");
    expect(
      await bb.platform.db.get(
        "SELECT 1 AS kept FROM docode_kept WHERE user_id = ?",
        "dee",
      ),
    ).toBeUndefined();
  });
});
