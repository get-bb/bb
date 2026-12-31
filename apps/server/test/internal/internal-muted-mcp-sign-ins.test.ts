import { describe, expect, it } from "vitest";
import { getAppSettings, listStoredEventRows, setAppSettings } from "@bb/db";
import { defaultAppSettings, threadScope } from "@bb/domain";
import {
  groupHostDaemonEvents,
  type HostDaemonEventEnvelope,
} from "@bb/host-daemon-contract";
import { internalAuthHeaders } from "../helpers/commands.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

function signInWarning(
  threadId: string,
  server: string,
): HostDaemonEventEnvelope {
  return {
    threadId,
    event: {
      type: "provider/warning",
      threadId,
      providerThreadId: "",
      scope: threadScope(),
      category: "general",
      summary: `MCP server "${server}" needs you to sign in again`,
      mcpSignIn: { server },
    },
  };
}

describe("muted MCP sign-in notices", () => {
  it("keeps the list when an older client saves settings without it", async () => {
    await withTestHarness(async (harness) => {
      const mutedMcpSignIns = [{ providerId: "codex", server: "linear" }];
      const { mutedMcpSignIns: _unset, ...olderSettings } = defaultAppSettings;
      for (const settings of [
        { ...defaultAppSettings, mutedMcpSignIns },
        olderSettings,
      ]) {
        const response = await harness.app.request("/api/v1/settings/general", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(settings),
        });
        expect(response.status).toBe(200);
      }
      expect(getAppSettings(harness.db).mutedMcpSignIns).toEqual(
        mutedMcpSignIns,
      );
    });
  });

  it("drops the notice only for the muted server of the muted provider", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps);
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const threadFor = (providerId: string) =>
        seedThread(harness.deps, {
          projectId: project.id,
          environmentId: environment.id,
          providerId,
          status: "active",
        }).id;
      const codexThread = threadFor("codex");
      const claudeThread = threadFor("claude-code");
      setAppSettings(harness.db, {
        ...defaultAppSettings,
        mutedMcpSignIns: [{ providerId: "codex", server: "linear" }],
      });

      const response = await harness.app.request("/internal/session/events", {
        method: "POST",
        headers: internalAuthHeaders(harness),
        body: JSON.stringify({
          sessionId: session.id,
          eventGroups: groupHostDaemonEvents([
            signInWarning(codexThread, "linear"),
            signInWarning(codexThread, "notion"),
            signInWarning(claudeThread, "linear"),
          ]),
        }),
      });

      expect(response.status).toBe(200);
      const noticedServers = (threadId: string) =>
        listStoredEventRows(harness.db, { threadId })
          .filter((row) => row.type === "provider/warning")
          .map((row) => JSON.parse(row.data).mcpSignIn.server);
      expect(noticedServers(codexThread)).toEqual(["notion"]);
      expect(noticedServers(claudeThread)).toEqual(["linear"]);
    });
  });
});
