import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { createPackagedAppLaunchArguments } from "../scripts/packaged-app-launch.mjs";

const execFileAsync = promisify(execFile);
const require = createRequire(__filename);
const electronBinary = require("electron") as string;
const IN_WINDOW_MENU_BAR_AVAILABLE =
  process.platform === "win32" ||
  (process.platform === "linux" && process.env.DISPLAY !== undefined);

it.runIf(IN_WINDOW_MENU_BAR_AVAILABLE)(
  "keeps the auto-hidden menu bar closed for Shift+Alt but opens it for Alt alone",
  async () => {
    const userDataDir = await mkdtemp(join(tmpdir(), "bb-menu-bar-alt-"));
    try {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const { stdout } = await execFileAsync(
        electronBinary,
        [
          ...createPackagedAppLaunchArguments({
            platform: process.platform,
            userDataDir,
          }),
          join(__dirname, "fixtures", "menu-bar-alt-guard-smoke.mjs"),
        ],
        { env, timeout: 15_000, windowsHide: true },
      );
      expect(JSON.parse(stdout)).toEqual({
        unguardedShiftAlt: true,
        guardedShiftAlt: false,
        guardedAlt: true,
      });
    } finally {
      await rm(userDataDir, { force: true, recursive: true });
    }
  },
  20_000,
);
