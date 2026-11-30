import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const require = createRequire(__filename);

it.skipIf(process.platform !== "win32")(
  "leaves the native menu hidden during Shift+Alt and opens it for standalone Alt",
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "bb-menu-focus-test-"));
    try {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const electronBinary = require("electron") as string;
      const fixture = join(
        __dirname,
        "fixtures",
        "windows-menu-focus-smoke.mjs",
      );
      const { stdout } = await execFileAsync(
        electronBinary,
        [fixture, dataDir],
        {
          env,
          timeout: 15_000,
          windowsHide: true,
        },
      );
      expect(stdout).toContain("Windows native menu checks passed");
    } finally {
      await rm(dataDir, { force: true, recursive: true });
    }
  },
  20_000,
);
