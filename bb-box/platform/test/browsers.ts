/**
 * The three browser engines, through playwright-core, and which of them a run uses. WebKit on
 * Linux is Playwright's build of WebKit (Safari's engine), not Safari.
 *
 * WebKit runs through an older playwright-core (1.61.1, build 2311), the build that is in the
 * Playwright cache on the development machine. That machine (Ubuntu 26.04) lacks some of the
 * libraries WebKit needs; `test/webkit-libs.sh` puts them in ~/.cache/bb-box-webkit-libs
 * without root, with a launcher this file uses when it is there (or `BB_BOX_WEBKIT` names
 * another).
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, firefox } from "playwright-core";
import { webkit } from "playwright-core-for-webkit";
import { test } from "vitest";

/** All three engines: what a test that exists because engines differ runs in, always. */
export const everyEngine = ["chromium", "firefox", "webkit"] as const;
export type Engine = (typeof everyEngine)[number];

/**
 * The engines this run uses: `BB_BOX_ENGINES`, a comma list (`chromium`, or
 * `chromium,webkit`), all three when it is not set. An engineer's own checks run in Chromium
 * only; the lead's run at each merge in all three.
 */
export const engines: readonly Engine[] = (() => {
  const given = process.env["BB_BOX_ENGINES"]?.trim();
  if (given === undefined || given === "") return everyEngine;
  const names = given.split(",").map((name) => name.trim());
  const unknown = names.filter((name) => !(everyEngine as readonly string[]).includes(name));
  if (unknown.length > 0 || names.length === 0) {
    throw new Error(
      `BB_BOX_ENGINES names ${unknown.join(", ")}: it takes ${everyEngine.join(", ")}.`,
    );
  }
  return everyEngine.filter((engine) => names.includes(engine));
})();

/**
 * For a test in a loop over `everyEngine` that is not there for an engine difference: `test`
 * in an engine this run uses, `test.skip` in the others. A test that is there for one is
 * written with `test` itself, and runs in all three whatever `BB_BOX_ENGINES` says.
 */
export const inEngines = (engine: Engine) => (engines.includes(engine) ? test : test.skip);

export const launch = async (engine: Engine): Promise<Browser> => {
  if (engine === "chromium") return chromium.launch();
  if (engine === "firefox") return firefox.launch();
  const launcher =
    process.env["BB_BOX_WEBKIT"] ?? join(homedir(), ".cache/bb-box-webkit-libs/webkit.sh");
  // The older playwright-core's types differ in parts these tests do not use.
  return (await webkit.launch(
    existsSync(launcher) ? { executablePath: launcher } : {},
  )) as unknown as Browser;
};
