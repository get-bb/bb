import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createFakePluginHost,
  startPlugin,
} from "@get-bb/plugin/bb-only/testing";
import { expect, it, vi } from "vitest";
import { createTailscalePlugin } from "./plugin.js";
import { systemTailscale, TAILSCALE_CLI_ENV } from "./tailscale-cli.js";

it.skipIf(process.platform === "win32")(
  "reads status from the macOS Tailscale app without a terminal environment",
  async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "bb-tailscale-"));
    const cli = path.join(dir, "Tailscale");
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb--tailscale",
      loopbackBaseUrl: "http://127.0.0.1:45926",
    });
    vi.stubEnv("TERM", undefined);
    vi.stubEnv("TAILSCALE_BE_CLI", undefined);
    vi.stubEnv("BB_TEST_TAILSCALE_INHERITED", "present");
    try {
      await writeFile(
        cli,
        `#!/bin/sh
if [ "$TAILSCALE_BE_CLI" != 1 ]; then
  echo "The app tried to start its GUI instead of the CLI."
  exit 0
fi
[ "$BB_TEST_TAILSCALE_INHERITED" = present ] || exit 2
case "$*" in
  "status --json")
    echo '{"BackendState":"Running","Self":{"DNSName":"test.example.ts.net."},"CertDomains":["test.example.ts.net"]}' ;;
  "serve status --json") echo '{}' ;;
  *) exit 3 ;;
esac
`,
        { mode: 0o755 },
      );
      await startPlugin(
        createTailscalePlugin({
          locate: systemTailscale({
            platform: "darwin",
            env: { [TAILSCALE_CLI_ENV]: cli },
          }),
        }),
        { bb },
      );

      const result = await harness.behavior.runCli(["status"]);
      expect(result.stdout).toContain("Tailscale: not set up");
      expect(process.env.TAILSCALE_BE_CLI).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
      await harness.lifecycle.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
