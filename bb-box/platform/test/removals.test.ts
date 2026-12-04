/**
 * The record of removals backends read (docs/protocol/2-calls.md, "A backend calling the
 * platform"), in process: it is written by the deletion of the member itself, once, and read a
 * page at a time from a cursor that names this database.
 */
import { Context, Effect, Layer } from "effect";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test } from "vitest";
import { Access } from "../src/access.ts";
import { Apps } from "../src/apps.ts";
import { Auth, clientIpHeader } from "../src/auth.ts";
import { Db } from "../src/db.ts";
import { Keys } from "../src/keys.ts";
import { Members, removalsPage } from "../src/members.ts";
import { readSettings, Settings } from "../src/settings.ts";
import { appsDir, cleanUp, portBase, tempDir } from "./platform.ts";

const port = portBase + 59;

afterEach(cleanUp);

const layer = (dataDir = tempDir("removals")) =>
  Members.layer.pipe(
    Layer.provideMerge(Access.layer),
    Layer.provideMerge(Auth.layer),
    Layer.provideMerge(Layer.mergeAll(Db.layer, Apps.layer, Keys.layer)),
    Layer.provideMerge(
      Settings.layer(
        readSettings(["--port", String(port)], {
          BB_BOX_DATA: dataDir,
          BB_BOX_APPS: appsDir(),
        }),
      ),
    ),
  );

/** Signs someone up through Better Auth's handler, as the sign-up route does. */
const signUp = (
  auth: Context.Service.Shape<typeof Auth>,
  email: string,
  headers: Record<string, string>,
) =>
  Effect.promise(async () => {
    const response = await auth.handler(
      new Request(`http://127.0.0.1:${port}/shell/auth/sign-up/email`, {
        method: "POST",
        // Each from an address of its own: Better Auth limits sign-ups per address.
        headers: {
          "content-type": "application/json",
          [clientIpHeader]: `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
          ...headers,
        },
        body: JSON.stringify({
          name: email.split("@")[0],
          email,
          password: "correct horse",
        }),
      }),
    );
    if (!response.ok) throw new Error(await response.text());
    return ((await response.json()) as { user: { id: string } }).user.id;
  });

/** The owner, and `n` members invited by them. */
const people = (n: number) =>
  Effect.gen(function* () {
    const auth = yield* Auth;
    const members = yield* Members;
    const setup = auth.setupLink!.split("/setup/")[1]!;
    const owner = yield* signUp(auth, "ada@example.com", { "bb-setup": setup });
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const { token } = members.invite(members.byId(owner)!);
      ids.push(
        yield* signUp(auth, `m${i}@example.com`, { "bb-invitation": token }),
      );
    }
    return ids;
  });

const run = <A, E>(
  effect: Effect.Effect<A, E, Members | Auth | Settings>,
  dataDir?: string,
) =>
  Effect.runPromise(effect.pipe(Effect.provide(layer(dataDir)), Effect.scoped));

test("each member who joined is recorded by the insert itself, in order; and those from before the record, once", async () => {
  const dataDir = tempDir("joins");
  const ids = await run(
    Effect.gen(function* () {
      const members = yield* Members;
      const [bea, cy] = yield* people(2);
      const owner = members.list()[0]!.id;
      expect(members.joinedSince("0")!.joined.map((r) => r.id)).toEqual([
        owner,
        bea,
        cy,
      ]);
      // From the cursor given, only who joins after.
      const { cursor } = members.joinedSince("0")!;
      expect(members.joinedSince(cursor)!.joined).toEqual([]);
      return [owner, bea!, cy!];
    }),
    dataDir,
  );
  // A data folder from before joins were recorded: the members there are recorded as it opens.
  const db = new DatabaseSync(join(dataDir, "platform.sqlite"));
  db.exec("delete from member_joined");
  db.close();
  await run(
    Effect.gen(function* () {
      const members = yield* Members;
      const joined = members.joinedSince("0")!.joined;
      expect(joined.map((r) => r.id)).toEqual(ids);
      expect(
        joined.every((r) => r.at > Date.now() - 60_000 && r.at <= Date.now()),
      ).toBe(true);
    }),
    dataDir,
  );
  // Recorded once: opening again adds nothing.
  await run(
    Effect.gen(function* () {
      const members = yield* Members;
      expect(members.joinedSince("0")!.joined.map((r) => r.id)).toEqual(ids);
    }),
    dataDir,
  );
});

test("the deletion of the member itself records the removal, whoever deletes it", async () => {
  await run(
    Effect.gen(function* () {
      const auth = yield* Auth;
      const members = yield* Members;
      const [bea] = yield* people(1);
      // Not through `remove`: the account deleted as a crash would leave it, the record and all.
      yield* auth.deleteUser(bea!);
      expect(members.removedSince("0")!.removed.map((r) => r.id)).toEqual([
        bea,
      ]);
    }),
  );
});

test("two removals of the same member at once record it once", async () => {
  await run(
    Effect.gen(function* () {
      const members = yield* Members;
      const [bea] = yield* people(1);
      const results = yield* Effect.all(
        [members.remove(bea!), members.remove(bea!), members.remove(bea!)].map(
          Effect.result,
        ),
        { concurrency: "unbounded" },
      );
      expect(results.some((result) => result._tag === "Success")).toBe(true);
      expect(members.removedSince("0")!.removed.map((r) => r.id)).toEqual([
        bea,
      ]);
    }),
  );
});

test("removals are read a page at a time, from the last one given", async () => {
  await run(
    Effect.gen(function* () {
      const members = yield* Members;
      const { dataDir } = yield* Settings;
      yield* people(0);
      const db = new DatabaseSync(join(dataDir, "platform.sqlite"), {
        timeout: 5000,
      });
      const insert = db.prepare(
        "insert into member_removed (member_id, removed_at) values (?, ?)",
      );
      for (let i = 0; i < removalsPage * 2 + 5; i++) insert.run(`mem_${i}`, i);
      db.close();
      const seen: string[] = [];
      let cursor = "0";
      let pages = 0;
      for (;;) {
        const page = members.removedSince(cursor)!;
        expect(page.removed.length).toBeLessThanOrEqual(100);
        cursor = page.cursor;
        if (page.removed.length === 0) break;
        pages++;
        seen.push(...page.removed.map((r) => r.id));
      }
      expect(pages).toBe(3);
      expect(removalsPage).toBe(100);
      expect(seen).toEqual(
        Array.from({ length: removalsPage * 2 + 5 }, (_, i) => `mem_${i}`),
      );
    }),
  );
});

test("a cursor from another database reads this one from the start", async () => {
  const cursorOf = (n: number) =>
    run(
      Effect.gen(function* () {
        const members = yield* Members;
        for (const id of yield* people(n)) yield* members.remove(id);
        return members.removedSince("0")!;
      }),
    );
  const first = await cursorOf(2);
  expect(first.removed).toHaveLength(2);
  // A data folder started again: another database, with more removals than the cursor counted.
  await run(
    Effect.gen(function* () {
      const members = yield* Members;
      for (const id of yield* people(3)) yield* members.remove(id);
      expect(members.removedSince(first.cursor)!.removed).toHaveLength(3);
      // Its own cursor still works.
      const own = members.removedSince("0")!;
      expect(members.removedSince(own.cursor)!.removed).toHaveLength(0);
    }),
  );
});

test("a cursor is read whole: one not of the platform's making is refused, one of another's restarts", async () => {
  await run(
    Effect.gen(function* () {
      const members = yield* Members;
      for (const id of yield* people(2)) yield* members.remove(id);
      const { cursor } = members.removedSince("0")!;
      const database = cursor.split(".")[0]!;
      for (const malformed of [
        "",
        "x",
        `${database}.`,
        `${database}.1.2`,
        `${database}.1x`,
        `${database}.-1`,
        `${database.toUpperCase()}.1`,
        `${database}.${"9".repeat(20)}`,
      ]) {
        expect(members.removedSince(malformed), malformed).toBeUndefined();
      }
      // The start, a number from before cursors named their database, and another database's.
      for (const foreign of ["0", "57", `${"0".repeat(16)}.1`]) {
        expect(members.removedSince(foreign)!.removed, foreign).toHaveLength(2);
      }
    }),
  );
});

test("joins and removals are two records: a cursor of one is to the other a cursor from elsewhere", async () => {
  await run(
    Effect.gen(function* () {
      const members = yield* Members;
      // Joins 1 to 3 (the owner and two members), then one removal.
      const [bea] = yield* people(2);
      yield* members.remove(bea!);
      const removals = members.removedSince("0")!;
      expect(removals.removed).toHaveLength(1);
      // The removals cursor is in the joins' range, and must not be read as a position there.
      expect(members.joinedSince(removals.cursor)!.joined).toHaveLength(3);
      const joins = members.joinedSince("0")!;
      expect(joins.cursor).not.toBe(removals.cursor);
      expect(members.joinedSince(joins.cursor)!.joined).toEqual([]);
      // And a joins cursor given to removals reads them from the start.
      expect(members.removedSince(joins.cursor)!.removed).toHaveLength(1);
      // A removals cursor a backend already keeps stays good.
      expect(members.removedSince(removals.cursor)!.removed).toEqual([]);
      // A joins cursor is read whole too.
      const database = joins.cursor.split(".")[0]!;
      for (const malformed of [
        `${database}.j`,
        `${database}.jj1`,
        `${database}.j1x`,
      ]) {
        expect(members.joinedSince(malformed), malformed).toBeUndefined();
      }
    }),
  );
});

test("a removal's number past what a double holds is read and given back as it is", async () => {
  await run(
    Effect.gen(function* () {
      const members = yield* Members;
      const { dataDir } = yield* Settings;
      yield* people(0);
      const db = new DatabaseSync(join(dataDir, "platform.sqlite"), {
        timeout: 5000,
      });
      db.exec(
        "insert into member_removed (seq, member_id, removed_at) values (9007199254740993, 'mem_far', 1)",
      );
      db.close();
      const page = members.removedSince("0")!;
      expect(page.removed.map((r) => r.id)).toEqual(["mem_far"]);
      expect(page.cursor).toMatch(/\.9007199254740993$/);
      expect(members.removedSince(page.cursor)!.removed).toEqual([]);
    }),
  );
});
