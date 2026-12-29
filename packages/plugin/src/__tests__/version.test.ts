import { readFile } from "node:fs/promises";
import { PLUGIN_API_MINIMUM_SDK, PLUGIN_API_VERSION } from "@bb/domain";
import { expect, it } from "vitest";
import { z } from "zod";

const manifest = z.object({
  version: z.string(),
  dependencies: z.record(z.string(), z.string()),
});

it("keeps the version that bb recommends equal to this package's version", async () => {
  const { version, dependencies } = manifest.parse(
    JSON.parse(
      await readFile(new URL("../../package.json", import.meta.url), "utf8"),
    ),
  );
  expect(PLUGIN_API_VERSION).toBe(version);
  expect(PLUGIN_API_MINIMUM_SDK).toMatch(/^\d+\.\d+\.\d+$/u);
  expect(dependencies["@get-bb/plugin-sdk"]).toBe("workspace:^");
});
