/**
 * The one place that ends everything a member has open (src/access.ts), in process: it must end
 * sessions by itself (deleting the account would end them anyway, so a test of removal alone
 * cannot tell whether it did anything), and removal must go through it.
 */
import { Context, Effect, Layer } from "effect";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test } from "vitest";
import { Access } from "../src/access.ts";
import { Apps } from "../src/apps.ts";
import { Auth } from "../src/auth.ts";
import { Db } from "../src/db.ts";
import { Keys } from "../src/keys.ts";
import { Members } from "../src/members.ts";
import { readSettings, Settings } from "../src/settings.ts";
import { appsDir, cleanUp, portBase, tempDir } from "./platform.ts";

const port = portBase + 59;

afterEach(cleanUp);

const settingsLayer = () =>
  Settings.layer(
    readSettings(["--port", String(port)], {
      BB_NEXT_DATA: tempDir("access"),
      BB_NEXT_APPS: appsDir(),
    }),
  );

const base = (settings: Layer.Layer<Settings>) =>
  Auth.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(Db.layer, Apps.layer, Keys.layer)),
    Layer.provideMerge(settings),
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
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ name: email.split("@")[0], email, password: "correct horse" }),
      }),
    );
    if (!response.ok) throw new Error(await response.text());
    return ((await response.json()) as { user: { id: string } }).user.id;
  });

const count = (dataDir: string, sql: string, id: string) => {
  const db = new DatabaseSync(join(dataDir, "platform.sqlite"), { readOnly: true });
  try {
    return (db.prepare(sql).get(id) as { n: number }).n;
  } finally {
    db.close();
  }
};

test("endEverything ends the member's sessions by itself, and leaves the account", async () => {
  const settings = settingsLayer();
  await Effect.runPromise(
    Effect.gen(function* () {
      const auth = yield* Auth;
      const access = yield* Access;
      const { dataDir } = yield* Settings;
      const setup = auth.setupLink!.split("/setup/")[1]!;
      const id = yield* signUp(auth, "ada@example.com", { "bb-setup": setup });
      expect(count(dataDir, `select count(*) as n from session where userId = ?`, id)).toBe(1);
      yield* access.endEverything(id);
      expect(count(dataDir, `select count(*) as n from session where userId = ?`, id)).toBe(0);
      expect(count(dataDir, `select count(*) as n from "user" where id = ?`, id)).toBe(1);
    }).pipe(Effect.provide(Access.layer.pipe(Layer.provideMerge(base(settings)))), Effect.scoped),
  );
});

test("removing a member goes through endEverything", async () => {
  const ended: string[] = [];
  const recording = Layer.succeed(Access)({
    endEverything: (userId) => Effect.sync(() => void ended.push(userId)),
    track: () => () => undefined,
    endSession: () => Effect.void,
    closeAll: () => undefined,
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      const auth = yield* Auth;
      const members = yield* Members;
      const setup = auth.setupLink!.split("/setup/")[1]!;
      const adaId = yield* signUp(auth, "ada@example.com", { "bb-setup": setup });
      const { token } = members.invite(members.byId(adaId)!);
      const beaId = yield* signUp(auth, "bea@example.com", { "bb-invitation": token });
      yield* members.remove(beaId);
      expect(ended).toEqual([beaId]);
      expect(members.byId(beaId)).toBeUndefined();
    }).pipe(
      Effect.provide(
        Members.layer.pipe(
          Layer.provideMerge(recording),
          Layer.provideMerge(base(settingsLayer())),
        ),
      ),
      Effect.scoped,
    ),
  );
});
