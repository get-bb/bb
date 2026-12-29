import {
  Background,
  Cli,
  Files,
  Hosts,
  People,
  Projects,
  Providers,
  Server,
  Storage,
  System,
  Threads,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { ProviderRetry } from "@get-bb/plugins/provider-retry";
import { accessibleService } from "./access.js";
import {
  listRunningAutomationRuns,
  migrations,
  setAutomationRunFailedRequest,
} from "./data.js";
import { ingestLegacyImport } from "./legacy-import.js";
import { pluginDataDirFromDb } from "./path.js";
import { Automations, type AutomationChange } from "./contract.js";
import {
  errorMessage,
  reconcileRunningAutomationRuns,
  settleAutomationRunsForThread,
} from "./run.js";
import { registerAutomationCli } from "./cli.js";
import { createScriptRunScope } from "./script-runner.js";
import { createAutomationService } from "./service.js";
import { followRetryDecisions } from "./retry-handoff.js";
import { sweepDueAutomations, SWEEP_INTERVAL_MS } from "./sweep.js";

export default definePlugin({
  inject: [
    Background,
    Cli,
    Files,
    Hosts,
    People,
    Projects,
    Providers,
    Server,
    Storage,
    System,
    Threads,
  ],
  optional: [ProviderRetry],
  provides: [Automations],
  async apply(ctx) {
    const bb = {
      pluginId: ctx.pluginId,
      logger: ctx.log,
      hosts: ctx.hosts,
      threads: ctx.threads,
      projects: ctx.projects,
      server: ctx.server,
      actAs: ctx.people.actAs,
      changed(event: AutomationChange) {
        if (ctx.signal.aborted) return;
        void provided.emit("changed", event).catch((error: unknown) => {
          if (!ctx.signal.aborted)
            ctx.log.warn(
              "Could not publish automation change: " + errorMessage(error),
            );
        });
      },
    };
    const readDecision = followRetryDecisions(ctx);
    const db = ctx.storage.sqlite();
    ctx.storage.migrate(db, migrations);
    const pluginDataDir = pluginDataDirFromDb(db);
    await ingestLegacyImport({
      bb: { storage: ctx.storage, logger: ctx.log },
      db,
      pluginDataDir,
    });
    const scriptRuns = createScriptRunScope();
    ctx.effect(() => () => scriptRuns.stop());

    const everything = createAutomationService({
      system: ctx.system,
      projects: ctx.projects,
      providers: ctx.providers,
      bb,
      threads: ctx.threads,
      db,
      pluginDataDir,
      scriptRuns,
    });

    const service = accessibleService(ctx.people, db, everything);

    const provided = ctx.provide(Automations, {
      ...service,
      create: (input) => service.create(input),
      list: async (input) => service.list(input),
      pause: async (input) => service.pause(input),
      resume: async (input) => service.resume(input),
      runs: async (input) => service.runs(input),
    });
    registerAutomationCli({
      bb: ctx,
      service,
      providers: ctx.providers,
      readScript: ({ hostId, path }) =>
        (hostId === undefined
          ? ctx.files.defaultHost()
          : ctx.files.onHost(hostId)
        ).read({ path }),
    });

    const failedRunIds = new Map<string, string[]>();
    ctx.on("threads/settled", (event) => {
      const settled = settleAutomationRunsForThread(bb, db, event);
      if (event.outcome === "failed" && settled.length > 0)
        failedRunIds.set(event.thread.id, settled);
      else failedRunIds.delete(event.thread.id);
    });
    ctx.on("threads/turnFailed", ({ threadId, requestId }) => {
      for (const runId of failedRunIds.get(threadId) ?? [])
        setAutomationRunFailedRequest(db, { runId, requestId });
      failedRunIds.delete(threadId);
    });

    ctx.background.service("automation-sweep", async (run) => {
      let uncheckedRuns: ReadonlySet<string> = new Set(
        listRunningAutomationRuns(db).map((run) => run.id),
      );
      let serverHostId: string | null = null;
      while (!run.signal.aborted) {
        try {
          if (uncheckedRuns.size > 0) {
            uncheckedRuns = await reconcileRunningAutomationRuns(
              bb,
              db,
              uncheckedRuns,
            );
          }
          serverHostId ??= (await ctx.system.config()).primaryHostId;
          await sweepDueAutomations(bb, db, {
            threads: ctx.threads,
            readDecision,
            pluginDataDir,
            serverHostId,
            scriptRuns,
            signal: run.signal,
          });
        } catch (error) {
          ctx.log.error(`Automation sweep failed: ${errorMessage(error)}`);
        }
        await run.sleep(SWEEP_INTERVAL_MS);
      }
    });
  },
});
