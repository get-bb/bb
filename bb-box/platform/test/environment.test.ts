/** The environment a backend is given (docs/protocol/2-calls.md, hop 2). */
import { hkdfSync } from "node:crypto";
import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { backendEnvironment, envProblem } from "../src/environment.ts";
import {
  appsDir,
  cleanUp,
  fixture,
  type Running,
  startPlatform,
} from "./platform.ts";

let platform: Running;
let seen: {
  own: Record<string, string>;
  token: string;
  secret: string;
  child: Record<string, string>;
};

beforeAll(async () => {
  platform = await startPlatform({
    apps: appsDir(fixture("apps", "environ")),
    env: {
      BB_TEST_WANTED: "wanted",
      BB_TEST_GROUP_ONE: "one",
      BB_TEST_UNWANTED: "unwanted",
      BB_ENVIRON_SETTING: "mine",
      BB_OTHER_SETTING: "another app's",
      BB_BOX_FRAME_TOKEN_SECONDS: "300",
      BB_BOX_GITHUB_CLIENT_ID: "Iv1.not-for-backends",
      BB_BOX_GITHUB_CLIENT_SECRET: "github-secret-not-for-backends",
      SOME_SECRET: "secret",
      LC_TIME: "C",
      HTTPS_PROXY: "",
    },
  });
  await platform.waitFor(/\[environ\] ready on/);
  seen = JSON.parse(
    readFileSync(
      join(platform.dataDir, "apps", "environ", "seen.json"),
      "utf8",
    ),
  );
});
afterAll(cleanUp);

test("a backend gets the platform's variables, the usual few and what its manifest names", () => {
  const { own } = seen;
  expect(own["BB_APP"]).toBe("environ");
  expect(own["BB_DATA_DIR"]).toBe(join(platform.dataDir, "apps", "environ"));
  expect(own["BB_PLATFORM_URL"]).toBe(`http://127.0.0.1:${platform.port}`);
  expect(own["PORT"]).toMatch(/^\d+$/);
  expect(own["BB_PUBLIC_URL"]).toBe(platform.url);
  expect(own["BB_OPEN_URL"]).toBe(`${platform.url}/open/environ`);
  expect(own["PATH"]!.split(":")[0]).toBe(dirname(process.execPath));
  expect(own["HOME"]).toBe(process.env["HOME"]);
  expect(own["LC_TIME"]).toBe("C");
  expect(own["BB_TEST_WANTED"]).toBe("wanted");
  expect(own["BB_TEST_GROUP_ONE"]).toBe("one");
  expect(own["BB_ENVIRON_SETTING"]).toBe("mine");
  // Nothing else of the platform's own environment.
  for (const name of [
    "BB_TEST_UNWANTED",
    "SOME_SECRET",
    "BB_OTHER_SETTING",
    "BB_BOX_DATA",
    "BB_BOX_APPS",
    "BB_BOX_FRAME_TOKEN_SECONDS",
    "BB_BOX_GITHUB_CLIENT_ID",
    "BB_BOX_GITHUB_CLIENT_SECRET",
  ]) {
    expect(own[name], name).toBeUndefined();
  }
  // Nor under another name.
  expect(JSON.stringify(own)).not.toContain("github-secret-not-for-backends");
  const allowed =
    /^(PORT|BB_(APP|WORKSPACE|PLATFORM_URL|PUBLIC_URL|OPEN_URL|JWKS_URL|DATA_DIR)|PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TZ|LANG|LANGUAGE|LC_.*|XDG_.*|(HTTPS?|ALL|NO)_PROXY|(https?|all|no)_proxy|NODE_EXTRA_CA_CERTS|SSL_CERT_(FILE|DIR)|BB_TEST_WANTED|BB_TEST_GROUP_.*|BB_ENVIRON_.*)$/;
  // Node and the shell add a few of their own as a command starts.
  const added = /^(_|PWD|OLDPWD|SHLVL)$/;
  for (const name of Object.keys(own)) {
    expect(allowed.test(name) || added.test(name), name).toBe(true);
  }
});

test("app-kit takes the app token out of the environment, so what the backend starts lacks it", () => {
  expect(seen.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
  expect(seen.own["BB_APP_TOKEN"]).toBeUndefined();
  expect(seen.child["BB_APP_TOKEN"]).toBeUndefined();
  expect(seen.child["BB_TEST_WANTED"]).toBe("wanted");
  expect(seen.child["BB_TEST_UNWANTED"]).toBeUndefined();
});

test("a backend has a secret of its app's own, kept apart from its data, which nothing it starts inherits", async () => {
  // Made from the platform's key, in the platform's folder, not in the app's own.
  const file = join(platform.dataDir, "app-secrets.key");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const key = Buffer.from(readFileSync(file, "utf8"), "base64url");
  const of = (app: string) =>
    Buffer.from(
      hkdfSync("sha256", key, Buffer.alloc(0), `bb-box app secret\0${app}`, 32),
    ).toString("base64url");
  expect(seen.secret).toBe(of("environ"));
  expect(seen.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(seen.secret).not.toBe(of("other"));
  expect(seen.own["BB_APP_SECRET"]).toBeUndefined();
  expect(seen.child["BB_APP_SECRET"]).toBeUndefined();
  // Nowhere in the app's folder.
  const appFolder = join(platform.dataDir, "apps", "environ");
  const { readdirSync } = await import("node:fs");
  for (const name of readdirSync(appFolder)) {
    if (name === "seen.json") continue;
    expect(readFileSync(join(appFolder, name), "utf8")).not.toContain(
      seen.secret,
    );
  }
  // The same after the platform starts again, on a block held for the rest of the test: the next
  // start comes back on its port, which no other test's platform takes meanwhile. (A start that
  // lost its port to another as it began would have tightened the key, said so, and been tried
  // again elsewhere, saying nothing.)
  await platform.stop();
  platform = await startPlatform({
    dataDir: platform.dataDir,
    apps: appsDir(fixture("apps", "environ")),
    hold: true,
  });
  await platform.waitFor(/\[environ\] ready on/);
  const again = JSON.parse(readFileSync(join(appFolder, "seen.json"), "utf8"));
  expect(again.secret).toBe(seen.secret);
  // A key others could read is made the platform's alone, and that is said at start.
  await platform.stop();
  chmodSync(file, 0o644);
  platform = await startPlatform({
    dataDir: platform.dataDir,
    apps: appsDir(fixture("apps", "environ")),
    port: platform.port,
  });
  await platform.waitFor(/\[environ\] ready on/);
  expect(platform.output()).toContain(
    `${file} could be read by others (mode 644); it is now the platform's alone (600).`,
  );
  expect(statSync(file).mode & 0o777).toBe(0o600);
  // A key it did not make is one sentence, and nothing starts.
  await platform.stop();
  writeFileSync(file, "not a key");
  const refused = await startPlatform({
    dataDir: platform.dataDir,
    apps: appsDir(fixture("apps", "environ")),
  }).then(
    () => "started",
    (error: Error) => error.message,
  );
  expect(refused).toContain(
    `${file} is malformed: it is not a key of 32 bytes in base64url.`,
  );
});

test("an app's own variables are BB_<APP>_..., never the platform's BB_BOX_...", () => {
  const source = {
    BB_REPORTS_MODEL: "m",
    BB_REPORTSX: "no",
    BB_BOX_DATA: "/data",
    BB_APP_TOKEN: "outer",
  };
  expect(backendEnvironment(source, "reports", [], {})).toMatchObject({
    BB_REPORTS_MODEL: "m",
  });
  expect(
    backendEnvironment(source, "reports", [], {})["BB_REPORTSX"],
  ).toBeUndefined();
  expect(
    backendEnvironment(source, "box", [], {})["BB_BOX_DATA"],
  ).toBeUndefined();
  // What the platform sets wins over anything of the same name.
  expect(
    backendEnvironment(source, "app", [], { BB_APP_TOKEN: "own" })[
      "BB_APP_TOKEN"
    ],
  ).toBe("own");
});

test("the platform's own variables are never given, however a manifest names them", () => {
  for (const env of [
    ["BB_BOX_DATA"],
    ["BB_B*"],
    ["BB_*"],
    ["B*"],
    ["BB_BOX_*"],
  ]) {
    expect(envProblem(env), env[0]).toBe(
      `"backend.env" names ${env[0]}, which could take the platform's own BB_BOX_... variables.`,
    );
  }
  expect(
    envProblem(["BB_BE*", "REPORTS_*", "BB_OTHER_SETTING"]),
  ).toBeUndefined();
  // And were one named anyway, it is not given.
  const env = backendEnvironment(
    { BB_BOX_DATA: "/data", BB_BE: "x" },
    "x",
    ["BB_B*"],
    {},
  );
  expect(env["BB_BOX_DATA"]).toBeUndefined();
  expect(env["BB_BE"]).toBe("x");
});

test("one app's own variables are never another installed app's", () => {
  const source = {
    BB_NOTES_IDLE_MS: "1",
    BB_NOTES_UI_THEME: "dark",
    BB_DO_MODEL: "a",
    BB_REPORTS_MODEL: "b",
  };
  const installed = ["notes", "notes-ui", "do", "reports"];
  const given = (id: string) =>
    Object.keys(backendEnvironment(source, id, [], {}, installed)).filter(
      (name) => name.startsWith("BB_"),
    );
  expect(given("notes")).toEqual(["BB_NOTES_IDLE_MS"]);
  expect(given("notes-ui")).toEqual(["BB_NOTES_UI_THEME"]);
  expect(given("do")).toEqual(["BB_DO_MODEL"]);
  expect(given("reports")).toEqual(["BB_REPORTS_MODEL"]);
});

test("an app may not have an id whose variables would be the platform's", async () => {
  const { loadApps } = await import("../src/apps.ts");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { tempDir } = await import("./platform.ts");
  const dir = join(tempDir("env-ids"), "apps");
  for (const id of ["box", "box-office", "boxer"]) {
    mkdirSync(join(dir, id), { recursive: true });
    writeFileSync(
      join(dir, id, "app.json"),
      JSON.stringify({ id, name: id, backend: { start: "true" } }),
    );
  }
  const { apps, refused } = loadApps(dir);
  expect(apps.map((app) => app.id)).toEqual(["boxer"]);
  expect(refused).toEqual([
    'apps/box/app.json: the id "box" would be given the platform\'s own variables (BB_BOX_...): choose another.',
    'apps/box-office/app.json: the id "box-office" would be given the platform\'s own variables (BB_BOX_...): choose another.',
  ]);
});
