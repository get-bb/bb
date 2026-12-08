import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

function renderOutput(tty: boolean, overrides: NodeJS.ProcessEnv): string {
  const env = { ...process.env };
  for (const key of ["NO_COLOR", "FORCE_COLOR", "CI", "TERM"]) {
    delete env[key];
  }
  return execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
        process.stdout.isTTY = ${tty};
        const { beginStep, endStep, green } = await import(${JSON.stringify(new URL("../src/launcher-output.ts", import.meta.url).href)});
        beginStep("Starting server");
        endStep(green("✓"), "Server listening");
      `,
    ],
    { encoding: "utf8", env: { ...env, ...overrides } },
  );
}

const plainOutput = "  ○  Starting server\n  ✓  Server listening\n";

describe("launcher output", () => {
  it.each([{}, { CI: "1" }, { NO_COLOR: "1" }])(
    "keeps redirected progress readable with %j",
    (env) => {
      expect(renderOutput(false, env)).toBe(plainOutput);
    },
  );
});
