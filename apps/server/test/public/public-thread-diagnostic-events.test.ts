import { describe, expect, it } from "vitest";
import { setAppSettings, findTimelineWindowBudgetFloorSequence } from "@bb/db";
import { defaultAppSettings, threadScope } from "@bb/domain";
import { groupHostDaemonEvents } from "@bb/host-daemon-contract";
import { threadTimelineResponseSchema } from "@bb/server-contract";
import { internalAuthHeaders } from "../helpers/commands.js";
import { readJson } from "../helpers/json.js";
import { seedEvent, seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

describe("diagnostic timeline visibility", () => {
  it.each([false, true])(
    "follows the setting, including cached responses, with development=%s",
    async (isDevelopment) => {
      await withTestHarness({ isDevelopment }, async (harness) => {
        const { thread } = seedThreadFixture(harness);
        const common = {
          threadId: thread.id,
          providerThreadId: "provider-session",
          scope: threadScope(),
        };
        seedEvent(harness.deps, {
          ...common,
          sequence: 1,
          type: "provider/unhandled",
          data: {
            providerId: "codex",
            rawType: "sdk/example",
            rawEvent: { jsonrpc: "2.0", method: "sdk/example" },
          },
        });
        seedEvent(harness.deps, {
          ...common,
          sequence: 2,
          type: "provider.env-resolved",
          data: {
            entries: [
              {
                name: "PLUGIN_TOKEN",
                source: { plugin: "auth" },
                value: { masked: true },
              },
            ],
          },
        });
        seedEvent(harness.deps, {
          ...common,
          sequence: 3,
          type: "provider/warning",
          data: {
            category: "config",
            summary: "A configuration needs attention",
          },
        });
        const readTitles = async () => {
          const response = await harness.app.request(
            `/api/v1/threads/${thread.id}/timeline`,
          );
          expect(response.status).toBe(200);
          const timeline = threadTimelineResponseSchema.parse(
            await readJson(response),
          );
          return timeline.rows.flatMap((row) =>
            row.kind === "system" ? [row.title] : [],
          );
        };
        expect(await readTitles()).toEqual(["Configuration warning"]);
        setAppSettings(harness.db, {
          ...defaultAppSettings,
          showDiagnosticEvents: true,
        });
        expect(await readTitles()).toEqual([
          "Unhandled Codex event",
          "Provider environment resolved",
          "Configuration warning",
        ]);
        setAppSettings(harness.db, defaultAppSettings);
        expect(await readTitles()).toEqual(["Configuration warning"]);
      });
    },
  );
});

it("excludes hidden diagnostics from rows and budgets while advancing the history snapshot", async () => {
  await withTestHarness(async (harness) => {
    const { thread } = seedThreadFixture(harness);
    const common = {
      threadId: thread.id,
      providerThreadId: "provider-session",
      scope: threadScope(),
    };
    const readTimeline = async () => {
      const response = await harness.app.request(
        `/api/v1/threads/${thread.id}/timeline`,
      );
      expect(response.status).toBe(200);
      return threadTimelineResponseSchema.parse(await readJson(response));
    };
    seedEvent(harness.deps, {
      ...common,
      sequence: 1,
      type: "provider/warning",
      data: { category: "config", summary: "Keep this visible" },
    });
    const before = await readTimeline();
    seedEvent(harness.deps, {
      ...common,
      sequence: 2,
      type: "provider.env-resolved",
      data: {
        entries: [
          {
            name: "LARGE",
            source: "shell",
            value: "x".repeat(5 * 1024 * 1024),
          },
        ],
      },
    });
    seedEvent(harness.deps, {
      ...common,
      sequence: 3,
      type: "provider/unhandled",
      data: {
        providerId: "codex",
        rawType: "noise",
        rawEvent: { jsonrpc: "2.0", method: "noise" },
      },
    });
    const after = await readTimeline();
    expect(after.rows).toEqual(before.rows);
    expect(after.maxSeq).toBe(3);
    expect(after.timelinePage.historySnapshot).not.toBe(
      before.timelinePage.historySnapshot,
    );
    expect(
      findTimelineWindowBudgetFloorSequence(harness.db, {
        threadId: thread.id,
        sequenceStart: 0,
        excludedTypes: [],
        eventBudget: 1,
        excludeDiagnosticEvents: true,
      }),
    ).toBeUndefined();
    for (const [sequence, subtype] of [
      [4, "model_fallback"],
      [5, "model_refusal_fallback"],
    ] as const) {
      seedEvent(harness.deps, {
        ...common,
        sequence,
        type: "provider/unhandled",
        data: {
          providerId: sequence === 4 ? "claude-code" : "custom-provider",
          rawType: "sdk/message",
          rawEvent: {
            jsonrpc: "2.0",
            method: "sdk/message",
            params: {
              message: {
                subtype,
                original_model: "original",
                fallback_model: "fallback",
              },
            },
          },
        },
      });
    }
    const visible = await readTimeline();
    expect(visible.maxSeq).toBe(5);
    expect(
      visible.rows.flatMap((row) => (row.kind === "system" ? [row.title] : [])),
    ).toEqual([
      "Configuration warning",
      "Model fallback: original → fallback",
      "Model fallback: original → fallback",
    ]);
  });
});

it("redacts credential-named provider.env-resolved entries on daemon ingestion and legacy event reads", async () => {
  await withTestHarness(async (harness) => {
    const { thread, session } = seedThreadFixture(harness);
    setAppSettings(harness.db, {
      ...defaultAppSettings,
      showDiagnosticEvents: true,
    });

    seedEvent(harness.deps, {
      threadId: thread.id,
      providerThreadId: "provider-session",
      scope: threadScope(),
      sequence: 1,
      type: "provider.env-resolved",
      data: {
        entries: [
          {
            name: "ANTHROPIC_AUTH_TOKEN",
            source: { plugin: "account-pool" },
            value: "legacy-stored-anthropic-token",
            reason: "Account Pooler hub token for this machine",
          },
          {
            name: "ANTHROPIC_BASE_URL",
            source: { plugin: "account-pool" },
            value: "http://127.0.0.1:3334/api/v1/plugins/account-pool/http",
            reason: "Routed through the Account Pooler hub",
          },
        ],
      },
    });

    const ingestResponse = await harness.app.request(
      "/internal/session/events",
      {
        method: "POST",
        headers: internalAuthHeaders(harness),
        body: JSON.stringify({
          sessionId: session.id,
          eventGroups: groupHostDaemonEvents([
            {
              threadId: thread.id,
              event: {
                type: "provider.env-resolved",
                threadId: thread.id,
                providerThreadId: "provider-session",
                scope: threadScope(),
                entries: [
                  {
                    name: "CODEX_POOL_AUTH_TOKEN",
                    source: { plugin: "account-pool" },
                    value: "ingested-codex-pool-token",
                    reason: "Account Pooler hub token for this machine",
                  },
                  {
                    name: "BB_ACCOUNT_POOL_PARENT_TOKEN",
                    source: { plugin: "account-pool" },
                    value: "ingested-parent-pool-token",
                    reason: "Account Pooler hub token for this machine",
                  },
                  {
                    name: "GITHUB_TOKEN",
                    source: "shell",
                    value: "ingested-github-shell-token",
                  },
                  {
                    name: "PATH",
                    source: "shell",
                    value: "/usr/bin",
                  },
                ],
              },
            },
          ]),
        }),
      },
    );
    expect(ingestResponse.status).toBe(200);

    const eventsResponse = await harness.app.request(
      `/api/v1/threads/${thread.id}/events?types=provider.env-resolved`,
    );
    expect(eventsResponse.status).toBe(200);
    const eventsBody = await eventsResponse.text();
    expect(eventsBody).not.toContain("legacy-stored-anthropic-token");
    expect(eventsBody).not.toContain("ingested-codex-pool-token");
    expect(eventsBody).not.toContain("ingested-parent-pool-token");
    expect(eventsBody).not.toContain("ingested-github-shell-token");
    expect(eventsBody).toContain(
      "http://127.0.0.1:3334/api/v1/plugins/account-pool/http",
    );
    expect(eventsBody).toContain("/usr/bin");

    const timelineResponse = await harness.app.request(
      `/api/v1/threads/${thread.id}/timeline`,
    );
    expect(timelineResponse.status).toBe(200);
    const timelineBody = await timelineResponse.text();
    expect(timelineBody).not.toContain("legacy-stored-anthropic-token");
    expect(timelineBody).not.toContain("ingested-codex-pool-token");
    expect(timelineBody).not.toContain("ingested-parent-pool-token");
    expect(timelineBody).not.toContain("ingested-github-shell-token");
    expect(timelineBody).toContain(
      "http://127.0.0.1:3334/api/v1/plugins/account-pool/http",
    );
  });
});
