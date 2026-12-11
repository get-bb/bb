import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { threads } from "@bb/db";
import { PERSONAL_PROJECT_ID, type PromptInput } from "@bb/domain";
import {
  api,
  waitFor,
  waitForStatus,
  type ThreadBody,
} from "../helpers/server-placed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const ECHO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/plugins/bb-plugin-echo-server",
);
const PROVIDER_ID = "echo-server-placed";

const MENTION_SOURCE = `
  export default function plugin(bb: any) {
    bb.ui.registerMentionProvider({
      id: "issues",
      label: "Issues",
      async search() {
        return [];
      },
      async resolve(itemId: string) {
        return { context: "Issue " + itemId + " details" };
      },
    });
  }
`;

interface BridgeLogEntry {
  call: string;
  threadId: string;
  detail?: unknown;
}

function bridgeLog(): BridgeLogEntry[] {
  const globals = globalThis as { __echoServerBridgeLog?: BridgeLogEntry[] };
  globals.__echoServerBridgeLog ??= [];
  return globals.__echoServerBridgeLog;
}

function promptsSeen(threadId: string): string[] {
  return bridgeLog()
    .filter(
      (entry) => entry.threadId === threadId && entry.call === "turnStart",
    )
    .map((entry) => String(entry.detail));
}

function mentionInput(text: string, itemId: string): PromptInput[] {
  return [
    {
      type: "text",
      text,
      mentions: [
        {
          start: 0,
          end: text.length,
          resource: {
            kind: "plugin",
            pluginId: "mentions",
            itemId,
            label: text.slice(1),
          },
        },
      ],
    },
  ];
}

async function installMentionPlugin(harness: TestAppHarness): Promise<void> {
  const rootDir = join(
    harness.config.dataDir,
    "fixtures",
    "bb-plugin-mentions",
  );
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: "bb-plugin-mentions",
      version: "0.1.0",
      bb: {
        name: "Mention provider fixture",
        description: "Mention provider plugin fixture.",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(join(rootDir, "server.ts"), MENTION_SOURCE);
  const entry = await harness.pluginService.installPath(rootDir);
  expect(entry.statusDetail ?? entry.status).toBe("running");
}

describe("plugin mentions in a thread placed in the bb server", () => {
  let harness: TestAppHarness;

  beforeEach(async () => {
    bridgeLog().length = 0;
    harness = await createTestAppHarness({ seedFirstPartyProviders: false });
    const echo = await harness.pluginService.installPath(ECHO_ROOT);
    expect(echo.statusDetail ?? echo.status).toBe("running");
    await installMentionPlugin(harness);
  });

  afterEach(async () => {
    await harness.pluginService.stop();
    await harness.cleanup();
  });

  it("gives the agent the mentioned item's context, under the trigger it was typed with, in the first message and in a follow-up, and names the thread after the person's text only", async () => {
    const thread = await api<ThreadBody>(harness, "POST", "/threads", {
      origin: "app",
      projectId: PERSONAL_PROJECT_ID,
      providerId: PROVIDER_ID,
      input: mentionInput("@First issue", "issues:ISS-1"),
      environment: { type: "project-default" },
    });
    await waitFor("the first turn", async () =>
      promptsSeen(thread.id).length === 1 ? true : null,
    );
    await waitForStatus(harness, thread.id, "idle");

    await api(harness, "POST", `/threads/${thread.id}/send`, {
      input: mentionInput("$Second issue", "issues:ISS-2"),
      mode: "auto",
    });
    await waitFor("the follow-up turn", async () =>
      promptsSeen(thread.id).length === 2 ? true : null,
    );

    const [first, second] = promptsSeen(thread.id);
    expect(first).toContain("@First issue");
    expect(first).toContain("Context for @First issue");
    expect(first).toContain("Issue ISS-1 details");
    expect(second).toContain("$Second issue");
    expect(second).toContain("Context for $Second issue");
    expect(second).toContain("Issue ISS-2 details");
    expect(
      harness.db
        .select()
        .from(threads)
        .all()
        .find((row) => row.id === thread.id)?.titleFallback,
    ).toBe("@First issue");
  });
});
