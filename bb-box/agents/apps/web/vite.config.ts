import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import { preloadInter } from "@bb-box/ui/vite";
import react from "@vitejs/plugin-react";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import compression from "compression";
import { playwright } from "vite-plus/test/browser-playwright";
import {
  defineProject,
  type TestProjectInlineConfiguration,
} from "vite-plus/test/config";
import "vite-plus/test/config";
import { defineConfig, type Connect, type Plugin } from "vite-plus";
import * as Hash from "effect/Hash";
import pkg from "./package.json" with { type: "json" };

import { thirdPartyLicensesPlugin } from "./scripts/lib/third-party-licenses";
import { tailwindPlugins } from "./vite/tailwind";
import { warmBundledDevPlugin } from "./vite/warmBundledDev";

// agents: the app's files are served by bb box's platform under `/apps/<app-id>/`, and loaded
// only inside the shell's frame (bb-box/docs/protocol/4-frames.md); Agents' app is `agents`.
// Every asset, dynamic import, font and wasm file is fetched from there.
const APP_BASE = "/apps/agents/";

const port = Number(process.env.PORT ?? 5733);
const explicitHost = process.env.HOST?.trim();
const host = explicitHost || "localhost";
const configuredAppVersion = process.env.APP_VERSION?.trim() || pkg.version;
const sourcemapEnv = process.env.AGENTS_WEB_SOURCEMAP?.trim().toLowerCase();

const bundledDevEnv = process.env.AGENTS_BUNDLED_DEV?.trim().toLowerCase();
const bundledDev = bundledDevEnv === "1" || bundledDevEnv === "true";

// None unless asked for (`AGENTS_WEB_SOURCEMAP=1` or `hidden`): the build is served in bb box's
// frame without its maps (apps/agents/scripts/frontend.ts), and a file that names a map that is
// not there is a failed request in the browser's tools.
const buildSourcemap: boolean | "hidden" =
  sourcemapEnv === "1" || sourcemapEnv === "true"
    ? true
    : sourcemapEnv === "hidden"
      ? "hidden"
      : false;

// A unit test file that only calls functions shares its worker's modules with the files run
// before it (`isolate: false`), so the app is not imported again for each of some two hundred
// files. A file that touches anything another could see (a mock, a spy, a fake clock, the
// environment, a global) keeps modules of its own. Which is which is read from the file.
const OWN_MODULES =
  /\bvi\b|import\.meta\.env|process\.env|globalThis|window\.|document\.|localStorage/;
const unitTestFiles = NodeFS.globSync("src/**/*.test.{ts,tsx}", {
  cwd: import.meta.dirname,
})
  .map((file) => file.replaceAll("\\", "/"))
  .filter((file) => !/\.browser\.test\.tsx?$/.test(file));
const sharedUnitTestFiles = unitTestFiles.filter(
  (file) =>
    !OWN_MODULES.test(
      NodeFS.readFileSync(NodePath.join(import.meta.dirname, file), "utf8"),
    ),
);

const unitTestProject = {
  extends: true,
  test: {
    name: "unit",
    include: ["src/**/*.test.{ts,tsx}"],
    exclude: ["src/**/*.browser.test.{ts,tsx}", ...sharedUnitTestFiles],
    hookTimeout: 15_000,
    testTimeout: 15_000,
    setupFiles: [
      "../../packages/shared/src/testing/longTempDir.ts",
      "./test/frame.ts",
    ],
  },
} satisfies TestProjectInlineConfiguration;

const sharedUnitTestProject = {
  extends: true,
  test: {
    name: "unit-shared",
    // Never empty, or it would take every file.
    include:
      sharedUnitTestFiles.length > 0
        ? sharedUnitTestFiles
        : ["src/none.test.ts"],
    isolate: false,
    hookTimeout: 15_000,
    testTimeout: 15_000,
    setupFiles: [
      "../../packages/shared/src/testing/longTempDir.ts",
      "./test/frame.ts",
    ],
  },
} satisfies TestProjectInlineConfiguration;

// Anything that renders React or touches the DOM is named *.browser.test.{ts,tsx} and runs
// in headless Chromium through the same plugins as the app, so it exercises compiled code.
// Vitest's fixed browser API port (63315) collides when two checkouts run
// browser tests at once, and `server.strictPort` above is inherited, so the
// second run fails instead of moving on. Hash the checkout path like
// scripts/dev-runner.ts does, into 61000-64999 (above Linux's ephemeral range).
const browserTestApiPort = Number(
  process.env.AGENTS_BROWSER_TEST_PORT ??
    61_000 + ((Hash.string(import.meta.dirname) >>> 0) % 4_000),
);

const browserTestProject = {
  extends: true,
  // Pre-bundled so the first test importing userEvent does not trigger a mid-run reload.
  optimizeDeps: { include: ["vite-plus/test/browser"] },
  test: {
    name: "browser",
    include: ["src/**/*.browser.test.{ts,tsx}"],
    setupFiles: ["./test/frame.ts"],
    hookTimeout: 15_000,
    testTimeout: 15_000,
    api: { port: browserTestApiPort, strictPort: false },
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
      screenshotFailures: false,
    },
  },
} satisfies TestProjectInlineConfiguration;

// Brotli quality 5 keeps encode time in the hundreds of ms; the default
// (quality 11) would trade the transfer stall for an equally long encode stall.
function devCompressionPlugin(): Plugin {
  return {
    name: "agents:dev-compression",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(
        compression({
          brotli: { params: { [NodeZlib.constants.BROTLI_PARAM_QUALITY]: 5 } },
        }) as unknown as Connect.NextHandleFunction,
      );
    },
  };
}

// Vite rejects requests whose Host header isn't localhost, which blocks sharing
// a dev server over Tailscale/LAN. Tailnet names are safe to allow wholesale:
// the DNS is controlled by tailscale, so they can't be rebound by an attacker.
const configuredAllowedHosts = (process.env.AGENTS_DEV_ALLOWED_HOSTS ?? "")
  .split(",")
  .map((entry) => entry.trim())
  .filter((entry) => entry.length > 0);
const allowedHosts = [".ts.net", ...configuredAllowedHosts];

export default defineConfig(({ command }) => {
  return {
    // The tests are served by Vitest from its own root.
    base: command === "build" ? APP_BASE : "/",
    assetsInclude: ["**/*.wasm"],
    plugins: [
      devCompressionPlugin(),
      thirdPartyLicensesPlugin({
        bundleName: "web",
        configFile: new URL(
          "../../third-party-licenses.config.json",
          import.meta.url,
        ),
        packageManifests: [
          { bundle: "web", path: new URL("./package.json", import.meta.url) },
        ],
      }),
      tanstackRouter({ autoCodeSplitting: true }),
      react({ compiler: true }),
      // agents: Inter asked for as the page's HTML is read, so its first text is not drawn again
      // when the face arrives (bb-box/packages/ui/src/vite.ts).
      preloadInter(),
      tailwindPlugins(bundledDev),
      warmBundledDevPlugin(),
    ],
    optimizeDeps: {
      include: [
        "@pierre/diffs",
        "@pierre/diffs/edit",
        "@pierre/diffs/react",
        "@pierre/diffs/worker/worker.js",
        "effect/Array",
        "effect/Order",
        "react-dom/client",
      ],
    },
    define: {
      "import.meta.env.APP_VERSION": JSON.stringify(configuredAppVersion),
    },
    resolve: {
      tsconfigPaths: true,
      dedupe: ["react", "react-dom"],
    },
    experimental: {
      bundledDev,
    },
    server: {
      host,
      port,
      strictPort: true,
      allowedHosts,
      // Transform the whole module graph at server start instead of on the
      // first request. Without this, a cold worktree discovers and transforms
      // modules one import-level at a time while the browser waits — which
      // over a tailnet origin turns into minutes of waterfall. Bundled dev
      // ignores this; warmBundledDevPlugin covers it there.
      warmup: {
        clientFiles: ["./src/main.tsx"],
      },
      // The HMR socket is pinned to HOST where one is set. Left unset, the
      // client derives it from the page origin, which is what makes HMR work
      // over Tailscale/LAN instead of failing an attempt against the wrong
      // machine's localhost first.
      ...(explicitHost
        ? {
            hmr: {
              protocol: "ws",
              host: explicitHost,
              clientPort: port,
            },
          }
        : {}),
    },
    // @tailwindcss/vite only emits a CSS sourcemap when devSourcemap is on; without it
    // rolldown flags the transform as SOURCEMAP_BROKEN on every sourcemapped build.
    css: {
      devSourcemap: buildSourcemap !== false,
    },
    build: {
      outDir: "dist",
      emptyOutDir: true,
      manifest: true,
      sourcemap: buildSourcemap,
    },
    test: {
      projects: [
        defineProject(unitTestProject),
        defineProject(sharedUnitTestProject),
        defineProject(browserTestProject),
      ],
    },
  };
});
