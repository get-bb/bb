/**
 * The three browser engines, through playwright-core. WebKit on Linux is Playwright's build of
 * WebKit (Safari's engine), not Safari.
 *
 * WebKit runs through an older playwright-core (1.61.1, build 2311), the build that is in the
 * Playwright cache on the development machine. That machine (Ubuntu 26.04) lacks some of the
 * libraries WebKit needs; `test/webkit-libs.sh` puts them in ~/.cache/bb-next-webkit-libs
 * without root, with a launcher this file uses when it is there (or `BB_NEXT_WEBKIT` names
 * another).
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, firefox } from "playwright-core";
import { webkit } from "playwright-core-for-webkit";

export const engines = ["chromium", "firefox", "webkit"] as const;
export type Engine = (typeof engines)[number];

export const launch = async (engine: Engine): Promise<Browser> => {
  if (engine === "chromium") return chromium.launch();
  if (engine === "firefox") return firefox.launch();
  const launcher =
    process.env["BB_NEXT_WEBKIT"] ?? join(homedir(), ".cache/bb-next-webkit-libs/webkit.sh");
  // The older playwright-core's types differ in parts these tests do not use.
  return (await webkit.launch(
    existsSync(launcher) ? { executablePath: launcher } : {},
  )) as unknown as Browser;
};
