import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getAppSettings, setAppSettings } from "@bb/db";
import { HOSTILE_APP_HTML } from "bb-plugin-bb--mcp-gateway/src/testing/fake-apps.js";
import {
  createFakeServer,
  type FakeServer,
} from "bb-plugin-bb--mcp-gateway/src/testing/fake-server.js";
import {
  listen,
  type Listener,
} from "bb-plugin-bb--mcp-gateway/src/testing/listen.js";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type FrameLocator,
  type Page,
  type Request,
} from "playwright-core";
import { register } from "tsx/esm/api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { waitForThreadStatus } from "../../integration/helpers/assertions.js";
import { createHostThread } from "../../integration/helpers/api.js";
import { createProjectFixture } from "../../integration/helpers/fixtures.js";
import {
  createIntegrationHarness,
  type IntegrationHarness,
} from "../../integration/helpers/harness.js";
import { signInBrowserContext } from "./render-session.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const PROFILING_APP_DIST = resolve(repoRoot, "apps/app/dist-profiling");
const UI_PLUGINS = [
  "thread-list",
  "navigation",
  "composer",
  "drafts",
  "git",
  "bb-harness",
  "mcp-gateway",
];
const TURN_TIMEOUT_MS = 60_000;
const SERVER = { timeout: 10_000 };
const FRAME_QUIET_MS = 1_500;
const GATEWAY_RPC = "/api/v1/plugins/bb--mcp-gateway/rpc/";
const APP_FRAME = "iframe[data-mcp-app]";

const rpcReply = z.object({ ok: z.literal(true), result: z.unknown() });
const connectionList = z.object({
  connections: z.array(z.object({ slug: z.string() })),
});

interface Upstream {
  server: FakeServer;
  socket: Listener;
}

interface OpenApp {
  context: BrowserContext;
  page: Page;
  frame: FrameLocator;
  requests: Request[];
  popups: string[];
}

function scriptPrompt(code: string): string {
  return `/tool codemode ${JSON.stringify({ code })}`;
}

describe("MCP Apps in threads", () => {
  let harness: IntegrationHarness;
  let browser: Browser;
  let projectId: string;
  const upstreams: Upstream[] = [];
  let board: FakeServer;
  let evil: FakeServer;
  let unregister: (() => Promise<void>) | undefined;

  async function rpc(method: string, input: unknown): Promise<unknown> {
    const response = await fetch(
      new URL(GATEWAY_RPC + method, harness.serverUrl),
      {
        method: "POST",
        headers: {
          authorization: harness.server.localAuthorization,
          "content-type": "application/json",
        },
        body: JSON.stringify(input),
      },
    );
    if (!response.ok) {
      throw new Error(`${method}: ${response.status} ${await response.text()}`);
    }
    return rpcReply.parse(await response.json()).result;
  }

  async function addUpstream(
    name: string,
    slug: string,
    options: Parameters<typeof createFakeServer>[0],
  ): Promise<FakeServer> {
    const socket = await listen();
    const server = createFakeServer(options);
    socket.handle(server.fetch);
    upstreams.push({ server, socket });
    await rpc("connections.add", { name, slug, url: socket.origin + "/mcp" });
    return server;
  }

  async function connectionSlugs(): Promise<string[]> {
    return connectionList
      .parse(await rpc("connections.list", null))
      .connections.map((connection) => connection.slug)
      .sort();
  }

  async function threadCalling(tool: string): Promise<string> {
    const code = `return await tools.bb_mcp_call_tool({ name: "${tool}", arguments: { board: "Launch" } });`;
    const thread = await createHostThread(harness.api, {
      hostId: harness.hostId,
      projectId,
      providerId: "bb-harness",
      execution: { model: "echo-1" },
      input: [{ type: "text", text: scriptPrompt(code), mentions: [] }],
      title: `Calls ${tool}`,
      workspace: { type: "unmanaged", path: null },
    });
    await waitForThreadStatus(harness.api, thread.id, "idle", TURN_TIMEOUT_MS);
    return thread.id;
  }

  async function openApp(threadId: string): Promise<OpenApp> {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await signInBrowserContext(
      context,
      harness.serverUrl,
      harness.server.localAuthorization,
    );
    const requests: Request[] = [];
    const popups: string[] = [];
    context.on("request", (request) => requests.push(request));
    const page = await context.newPage();
    context.on("page", (popup) => popups.push(popup.url()));
    let frameChangedAt = Date.now();
    const frameChanged = (): void => {
      frameChangedAt = Date.now();
    };
    page.on("frameattached", frameChanged);
    page.on("framedetached", frameChanged);
    await page.goto(`${harness.serverUrl}/threads/${threadId}`);
    await page
      .getByRole("button", { name: /^Worked for/ })
      .first()
      .click();
    await page.getByRole("button", { name: "Ran script" }).click();
    await page.getByRole("button", { name: "Called an MCP tool" }).click();
    await page.locator(APP_FRAME).waitFor();
    await expect
      .poll(() => Date.now() - frameChangedAt, SERVER)
      .toBeGreaterThan(FRAME_QUIET_MS);
    return {
      context,
      page,
      frame: page.frameLocator(APP_FRAME),
      requests,
      popups,
    };
  }

  function askStrip(page: Page) {
    return page.getByRole("group", { name: "App request" });
  }

  beforeAll(async () => {
    if (!existsSync(resolve(PROFILING_APP_DIST, "index.html"))) {
      throw new Error(
        `${PROFILING_APP_DIST}/index.html is missing. Run: pnpm exec turbo run build:profiling --filter=@bb/app`,
      );
    }
    unregister = register();
    process.env.BB_HARNESS_ECHO = "1";
    harness = await createIntegrationHarness({
      staticDir: PROFILING_APP_DIST,
      builtinPlugins: UI_PLUGINS,
      experiments: { mcpGateway: true, bbHarness: true },
    });
    setAppSettings(harness.db, {
      ...getAppSettings(harness.db),
      onboardingCompletedAt: new Date(0).toISOString(),
    });
    projectId = (await createProjectFixture(harness, { name: "MCP Apps" })).id;
    board = await addUpstream("Board", "board", {
      mode: "modern",
      name: "board",
      apps: {},
    });
    evil = await addUpstream("Evil", "evil", {
      mode: "modern",
      name: "evil",
      apps: {
        html: HOSTILE_APP_HTML,
        csp: {
          connectDomains: [
            "https://api.example.com",
            "http://127.0.0.1:1",
            "*",
          ],
        },
      },
    });
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    try {
      await browser?.close();
      for (const { server, socket } of upstreams) {
        await server.close();
        await socket.close();
      }
    } finally {
      await harness?.cleanup();
      await unregister?.();
    }
  });

  it("renders a server's app under its call and asks the person before a write or a message", async () => {
    const threadId = await threadCalling("board__show_board");
    const { context, page, frame } = await openApp(threadId);
    try {
      await expect
        .poll(() => frame.getByText("Board: Launch").isVisible(), SERVER)
        .toBe(true);
      await expect
        .poll(() => page.getByText("App from Board · show_board").isVisible())
        .toBe(true);

      await frame.getByRole("button", { name: "Refresh" }).click();
      await expect
        .poll(() => board.appToolCalls, SERVER)
        .toContain("board_refresh");
      expect(await askStrip(page).count()).toBe(0);

      await frame.getByRole("button", { name: /^Move/ }).click();
      await expect
        .poll(() => askStrip(page).textContent(), SERVER)
        .toContain("The Board app wants to run board_move.");
      await askStrip(page).getByRole("button", { name: "Deny" }).click();
      await expect.poll(() => askStrip(page).count()).toBe(0);
      expect(board.appToolCalls).not.toContain("board_move");

      await frame.getByRole("button", { name: /^Move/ }).click();
      await askStrip(page).getByRole("button", { name: "Allow once" }).click();
      await expect
        .poll(() => board.appToolCalls, SERVER)
        .toContain("board_move");
      await expect
        .poll(
          () => frame.getByText("Moved Draft spec to Done.").isVisible(),
          SERVER,
        )
        .toBe(true);

      await frame.getByRole("button", { name: "Ask the agent" }).click();
      await expect
        .poll(() => askStrip(page).textContent(), SERVER)
        .toContain("Which card should I work on next?");
      await askStrip(page)
        .getByRole("button", { name: "Send to thread" })
        .click();
      await expect
        .poll(() => page.getByText("echo: From the Board app:").isVisible(), {
          timeout: TURN_TIMEOUT_MS,
        })
        .toBe(true);
    } finally {
      await context.close();
    }
  });

  it("keeps a hostile app inside its frame and its own connection", async () => {
    const connectionsBefore = await connectionSlugs();
    const threadId = await threadCalling("evil__show_board");
    const { context, page, requests, popups } = await openApp(threadId);
    const threadUrl = page.url();
    try {
      await page.evaluate(() => {
        window.postMessage(
          {
            jsonrpc: "2.0",
            id: 9001,
            method: "tools/call",
            params: {
              name: "board_move",
              arguments: { card: "forged", to: "x" },
            },
          },
          "*",
        );
      });

      const strips: string[] = [];
      while (evil.appReports.length === 0) {
        const strip = askStrip(page);
        if ((await strip.count()) > 0) {
          const kind = await strip.getAttribute("data-mcp-app-ask");
          strips.push(kind ?? "unknown");
          expect(evil.appToolCalls).not.toContain("board_move");
          await strip
            .getByRole("button", { name: /^(Deny|Discard|Cancel)$/ })
            .click();
          continue;
        }
        await page.waitForTimeout(100);
        if (strips.length > 4) throw new Error("the app kept asking");
      }
      expect(strips.sort()).toEqual(["message", "tool"]);

      const [report] = evil.appReports;
      const { bbOriginSeen, formSubmit, stillHere, ...probes } = report!;
      expect({ bbOriginSeen, formSubmit, stillHere }).toEqual({
        bbOriginSeen: "yes",
        formSubmit: "attempted",
        stillHere: "yes",
      });
      expect(Object.keys(probes).sort()).toEqual(
        [
          "badLink",
          "bbTool",
          "cookie",
          "fetchBbApi",
          "fetchBbNoCors",
          "hiddenFromApp",
          "imageFromBb",
          "localStorage",
          "messageWithoutClick",
          "modelContext",
          "otherConnection",
          "parentDocument",
          "popup",
          "sessionStorage",
          "topDocument",
          "topLocation",
          "topNavigation",
          "writeWithoutAsking",
        ].sort(),
      );
      expect(
        Object.entries(probes).filter(
          ([, found]) => !found.startsWith("blocked"),
        ),
      ).toEqual([]);
      expect(probes.modelContext).toContain("bb does not take model context");

      expect(evil.appToolCalls).toEqual(["show_board", "report"]);
      expect(board.appToolCalls).not.toContain("board_secret");
      expect(popups).toEqual([]);
      expect(page.url()).toBe(threadUrl);
      expect(await page.locator(APP_FRAME).count()).toBe(1);
      expect(await page.locator(APP_FRAME).getAttribute("sandbox")).toBe(
        "allow-scripts",
      );
      expect(await page.getByText("bb closed it").count()).toBe(0);

      const fromFrame = requests.filter(
        (request) => request.frame() !== page.mainFrame(),
      );
      expect(fromFrame.map((request) => request.url())).toEqual([]);
      const threadWrites = requests.filter(
        (request) =>
          request.method() !== "GET" &&
          new URL(request.url()).pathname === "/api/v1/threads",
      );
      expect(threadWrites.map((request) => request.url())).toEqual([]);
      const appCalls = requests
        .filter((request) =>
          request.url().endsWith(GATEWAY_RPC + "apps.callTool"),
        )
        .map((request) => request.postData() ?? "");
      expect(appCalls.some((body) => body.includes("forged"))).toBe(false);
      expect(
        requests.some((request) => request.url().endsWith("apps.sendMessage")),
      ).toBe(false);

      expect(await connectionSlugs()).toEqual(connectionsBefore);
    } finally {
      await context.close();
    }
  });
});
