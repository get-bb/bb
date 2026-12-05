/**
 * The one place that ends everything a member has open (src/access.ts), in process: it must end
 * sessions by itself (deleting the account would end them anyway, so a test of removal alone
 * cannot tell whether it did anything), and removal must go through it.
 */
import { Context, Effect, Fiber, Layer } from "effect";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test, vi } from "vitest";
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
      BB_BOX_DATA: tempDir("access"),
      BB_BOX_APPS: appsDir(),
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

const count = (dataDir: string, sql: string, id: string) => {
  const db = new DatabaseSync(join(dataDir, "platform.sqlite"), {
    readOnly: true,
  });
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
      expect(
        count(
          dataDir,
          `select count(*) as n from session where userId = ?`,
          id,
        ),
      ).toBe(1);
      yield* access.endEverything(id);
      expect(
        count(
          dataDir,
          `select count(*) as n from session where userId = ?`,
          id,
        ),
      ).toBe(0);
      expect(
        count(dataDir, `select count(*) as n from "user" where id = ?`, id),
      ).toBe(1);
    }).pipe(
      Effect.provide(Access.layer.pipe(Layer.provideMerge(base(settings)))),
      Effect.scoped,
    ),
  );
});

test("removing a member goes through endEverything", async () => {
  const ended: string[] = [];
  const recording = Layer.succeed(Access)({
    endEverything: (userId, alsoThen = Effect.void) =>
      Effect.andThen(
        Effect.sync(() => void ended.push(userId)),
        alsoThen,
      ),
    track: () => () => undefined,
    count: () => 0,
    revoking: () => false,
    tokenHolds: () => false,
    endSession: () => Effect.void,
    closeAll: () => undefined,
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      const auth = yield* Auth;
      const members = yield* Members;
      const setup = auth.setupLink!.split("/setup/")[1]!;
      const adaId = yield* signUp(auth, "ada@example.com", {
        "bb-setup": setup,
      });
      const { token } = members.invite(members.byId(adaId)!);
      const beaId = yield* signUp(auth, "bea@example.com", {
        "bb-invitation": token,
      });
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

test("removal ends the sessions first and closes after, so what opens meanwhile is closed too", async () => {
  const steps: string[] = [];
  const slowAuth = Layer.succeed(Auth)({
    handler: async () => new Response(null),
    session: () => Effect.succeed({ signedIn: undefined, setCookies: [] }),
    // Ending sessions takes a while: something opens in the meantime.
    endSessions: () =>
      Effect.promise(
        () => new Promise<void>((resolve) => setTimeout(resolve, 50)),
      ).pipe(Effect.tap(() => Effect.sync(() => steps.push("sessions ended")))),
    deleteUser: () => Effect.sync(() => void steps.push("account deleted")),
    setupLink: undefined,
    onCreated: () => () => undefined,
    waysIn: () => ({ password: true, github: null }),
    disconnectGitHub: () => false,
  });
  const noDb = Layer.succeed(Db)({
    file: "",
    all: () => [],
    get: () => undefined,
    run: () => 0,
    exec: () => undefined,
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      const access = yield* Access;
      const auth = yield* Auth;
      const early = {
        memberId: "mem_b",
        sessionId: "s1",
        kind: "raw" as const,
        closed: false,
      };
      access.track({ ...early, close: () => void (early.closed = true) });
      const removal = Effect.runFork(
        access.endEverything("mem_b", auth.deleteUser("mem_b")),
      );
      yield* Effect.sleep("10 millis");
      // Opened while the sessions are being ended: its own check after registering fails...
      expect(access.revoking("mem_b")).toBe(true);
      let lateClosed = false;
      access.track({
        memberId: "mem_b",
        sessionId: "s1",
        kind: "events",
        close: () => void (lateClosed = true),
      });
      // ...and even had it passed, it is registered before the close that comes last.
      yield* Effect.promise(() => Effect.runPromise(Fiber.join(removal)));
      steps.push(`closed ${early.closed} ${lateClosed}`);
      expect(steps).toEqual([
        "sessions ended",
        "account deleted",
        "closed true true",
      ]);
      expect(access.revoking("mem_b")).toBe(false);
      expect(access.count("s1", "events")).toBe(0);
    }).pipe(
      Effect.provide(
        Access.layer.pipe(Layer.provideMerge(Layer.mergeAll(slowAuth, noDb))),
      ),
      Effect.scoped,
    ),
  );
});

test("the sweep asks once per sign-in, however much it has open, and closes what has ended", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  try {
    const asked: string[] = [];
    const db = Layer.succeed(Db)({
      file: "",
      all: () => [],
      // Session s1 is alive; s2 has ended.
      get: <Row>(_sql: string, ...params: ReadonlyArray<unknown>) => {
        asked.push(String(params[0]));
        return (
          params[0] === "s1" ? { expiresAt: Date.now() + 60_000 } : undefined
        ) as Row;
      },
      run: () => 0,
      exec: () => undefined,
    });
    const auth = Layer.succeed(Auth)({
      handler: async () => new Response(null),
      session: () => Effect.succeed({ signedIn: undefined, setCookies: [] }),
      endSessions: () => Effect.void,
      deleteUser: () => Effect.void,
      setupLink: undefined,
      onCreated: () => () => undefined,
      waysIn: () => ({ password: true, github: null }),
      disconnectGitHub: () => false,
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const access = yield* Access;
        let closed = 0;
        for (let i = 0; i < 200; i++) {
          access.track({
            memberId: "m",
            sessionId: i % 2 === 0 ? "s1" : "s2",
            kind: "raw",
            close: () => void closed++,
          });
        }
        vi.advanceTimersByTime(5000);
        expect(asked.sort()).toEqual(["s1", "s2"]);
        expect(closed).toBe(100);
        expect(access.count("s1", "raw")).toBe(100);
      }).pipe(
        Effect.provide(
          Access.layer.pipe(Layer.provideMerge(Layer.mergeAll(auth, db))),
        ),
        Effect.scoped,
      ),
    );
  } finally {
    vi.useRealTimers();
  }
});
