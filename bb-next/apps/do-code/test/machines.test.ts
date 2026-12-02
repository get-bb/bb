/**
 * The opt-in machine on this computer (`DOCODE_SANDBOX=local`): what it keeps is in the app's
 * data folder, which the platform gives it, and not in the folder the app is installed in.
 */
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { cleanUp, withTwo } from "../../../platform/test/platform.ts";
import { Client, doCodeApp, doCodeApps, echoEnv, requestId, settled, toolsOf } from "./helpers.ts";

afterAll(cleanUp);

test("the local machine works in a folder under the app's data folder", async () => {
  const installed = join(doCodeApp, ".data");
  const there = existsSync(installed);
  const {
    platform,
    ada: person,
    workspace,
  } = await withTwo({ apps: doCodeApps(), env: { ...echoEnv, DOCODE_SANDBOX: "local" } });
  await platform.waitFor(/\[do-code\] ready/);
  const ada = new Client(platform, person, workspace);
  const thread = await ada.ok("threads.create", { requestId: requestId() });
  const view = await ada.follow(thread.id);
  const command = JSON.stringify({ command: "pwd" });
  await ada.ok("threads.send", {
    threadId: thread.id,
    text: `/tool bash ${command}`,
    requestId: requestId(),
  });
  const state = await view.until((found) => settled(found) && toolsOf(found).length > 0, 60_000);
  const [call] = toolsOf(state);
  expect(call).toMatchObject({ status: "done" });
  const folder = String(call!.output).trim();
  expect(folder.startsWith(realpathSync(platform.dataDir))).toBe(true);
  // Nothing was written where the app is installed.
  expect(existsSync(installed)).toBe(there);
}, 90_000);
