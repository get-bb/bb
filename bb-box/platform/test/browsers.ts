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

import { type Engine, everyEngine } from "./engines.ts";
export { type Engine, engines, everyEngine } from "./engines.ts";

/**
 * Engines side by side. A suite whose tests share a platform and run in order is a function of
 * the engine, run by one file per engine, a line each (`browserSuite("firefox")` in
 * browser-firefox.test.ts, and so on): vitest runs files at once, each in its own worker. Where
 * the suite takes a fixed port, each engine needs its own: this gives it, `step` apart from
 * `base` (so `base` to `base + 2 * step` stay in the engineer's range). A suite of one test per
 * engine, each with its own platform and browser, can stay in one file, its engines in
 * `describe.concurrent` (package/test/scenario.test.ts).
 */
export const enginePort = (base: number, engine: Engine, step = 1) =>
  base + everyEngine.indexOf(engine) * step;

export const launch = async (engine: Engine): Promise<Browser> => {
  if (engine === "chromium") return chromium.launch();
  if (engine === "firefox") return firefox.launch();
  const launcher =
    process.env["BB_BOX_WEBKIT"] ??
    join(homedir(), ".cache/bb-box-webkit-libs/webkit.sh");
  // The older playwright-core's types differ in parts these tests do not use.
  return (await webkit.launch(
    existsSync(launcher) ? { executablePath: launcher } : {},
  )) as unknown as Browser;
};
