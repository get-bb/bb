/** The environment a backend is given (docs/protocol/2-calls.md, hop 2). */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { backendEnvironment, envProblem } from "../src/environment.ts";
import { appsDir, cleanUp, fixture, type Running, startPlatform } from "./platform.ts";

let platform: Running;
let seen: {
  own: Record<string, string>;
  token: string;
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
      BB_NEXT_FRAME_TOKEN_SECONDS: "300",
      SOME_SECRET: "secret",
      LC_TIME: "C",
      HTTPS_PROXY: "",
    },
  });
  await platform.waitFor(/\[environ\] ready on/);
  seen = JSON.parse(readFileSync(join(platform.dataDir, "apps", "environ", "seen.json"), "utf8"));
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
    "BB_NEXT_DATA",
    "BB_NEXT_APPS",
    "BB_NEXT_FRAME_TOKEN_SECONDS",
  ]) {
    expect(own[name], name).toBeUndefined();
  }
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

test("an app's own variables are BB_<APP>_..., never the platform's BB_NEXT_...", () => {
  const source = {
    BB_DO_CODE_MODEL: "m",
    BB_DO_CODEX: "no",
    BB_NEXT_DATA: "/data",
    BB_APP_TOKEN: "outer",
  };
  expect(backendEnvironment(source, "do-code", [], {})).toMatchObject({ BB_DO_CODE_MODEL: "m" });
  expect(backendEnvironment(source, "do-code", [], {})["BB_DO_CODEX"]).toBeUndefined();
  expect(backendEnvironment(source, "next", [], {})["BB_NEXT_DATA"]).toBeUndefined();
  // What the platform sets wins over anything of the same name.
  expect(backendEnvironment(source, "app", [], { BB_APP_TOKEN: "own" })["BB_APP_TOKEN"]).toBe(
    "own",
  );
});

test("the platform's own variables are never given, however a manifest names them", () => {
  for (const env of [["BB_NEXT_DATA"], ["BB_N*"], ["BB_*"], ["B*"], ["BB_NEXT_*"]]) {
    expect(envProblem(env), env[0]).toBe(
      `"backend.env" names ${env[0]}, which could take the platform's own BB_NEXT_... variables.`,
    );
  }
  expect(envProblem(["BB_NO*", "DOCODE_*", "BB_OTHER_SETTING"])).toBeUndefined();
  // And were one named anyway, it is not given.
  const env = backendEnvironment({ BB_NEXT_DATA: "/data", BB_NO: "x" }, "x", ["BB_N*"], {});
  expect(env["BB_NEXT_DATA"]).toBeUndefined();
  expect(env["BB_NO"]).toBe("x");
});

test("one app's own variables are never another installed app's", () => {
  const source = {
    BB_AGENTS_IDLE_MS: "1",
    BB_AGENTS_UI_THEME: "dark",
    BB_DO_MODEL: "a",
    BB_DO_CODE_MODEL: "b",
  };
  const installed = ["agents", "agents-ui", "do", "do-code"];
  const given = (id: string) =>
    Object.keys(backendEnvironment(source, id, [], {}, installed)).filter((name) =>
      name.startsWith("BB_"),
    );
  expect(given("agents")).toEqual(["BB_AGENTS_IDLE_MS"]);
  expect(given("agents-ui")).toEqual(["BB_AGENTS_UI_THEME"]);
  expect(given("do")).toEqual(["BB_DO_MODEL"]);
  expect(given("do-code")).toEqual(["BB_DO_CODE_MODEL"]);
});

test("an app may not have an id whose variables would be the platform's", async () => {
  const { loadApps } = await import("../src/apps.ts");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { tempDir } = await import("./platform.ts");
  const dir = join(tempDir("env-ids"), "apps");
  for (const id of ["next", "next-door", "nextdoor"]) {
    mkdirSync(join(dir, id), { recursive: true });
    writeFileSync(
      join(dir, id, "app.json"),
      JSON.stringify({ id, name: id, backend: { start: "true" } }),
    );
  }
  const { apps, refused } = loadApps(dir);
  expect(apps.map((app) => app.id)).toEqual(["nextdoor"]);
  expect(refused).toEqual([
    'apps/next/app.json: the id "next" would be given the platform\'s own variables (BB_NEXT_...): choose another.',
    'apps/next-door/app.json: the id "next-door" would be given the platform\'s own variables (BB_NEXT_...): choose another.',
  ]);
});
