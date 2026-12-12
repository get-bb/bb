import {
  background,
  legacy,
  logger,
  storage,
  threads,
  projects,
  providers,
  files,
  system,
  definePlugin,
} from "@get-bb/plugin-sdk/next";
import { listRunningAutomationRuns, migrations } from "./data.js";
import { ingestLegacyImport } from "./legacy-import.js";
import { pluginDataDirFromDb } from "./path.js";
import { automationRpcContract, createRpcHandlers } from "./rpc.js";
import {
  errorMessage,
  reconcileRunningAutomationRuns,
  settleAutomationRunsForThread,
} from "./run.js";
import { registerAutomationCli } from "./cli.js";
import { createScriptRunScope } from "./script-runner.js";
import { createAutomationService } from "./service.js";
import { remoteRetryDecision } from "./retry-handoff.js";
import { sweepDueAutomations, SWEEP_INTERVAL_MS } from "./sweep.js";

export default definePlugin({
  inject: {
    files,
    system,
    background,
    legacy,
    logger,
    storage,
    threads,
    projects,
    providers,
  },
  async apply(ctx) {
    const bb = ctx.legacy;
    const fallback = remoteRetryDecision(ctx.remote);
    const db = ctx.storage.database();
    ctx.storage.migrate(db, migrations);
    const pluginDataDir = pluginDataDirFromDb(db);
    await ingestLegacyImport({ bb, db, pluginDataDir });
    const scriptRuns = createScriptRunScope();
    ctx.effect(() => () => scriptRuns.stop());

    const service = createAutomationService({
      system: ctx.system,
      projects: ctx.projects,
      providers: ctx.providers,
      bb,
      threads: ctx.threads,
      db,
      pluginDataDir,
      scriptRuns,
    });

    bb.rpc.register(automationRpcContract, createRpcHandlers(service));
    registerAutomationCli({
      system: ctx.system,
      bb,
      service,
      providers: ctx.providers,
      readScript: ({ hostId, path }) =>
        (hostId === undefined
          ? ctx.files.defaultHost()
          : ctx.files.onHost(hostId)
        ).read({ path }),
    });

    ctx.on("thread.settled", (event) => {
      settleAutomationRunsForThread(bb, db, event);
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
            fallback,
            getRetryDecisions: () => ctx.get("provider-retry:decisions"),
            pluginDataDir,
            serverHostId,
            scriptRuns,
          });
        } catch (error) {
          ctx.logger.error(`Automation sweep failed: ${errorMessage(error)}`);
        }
        await run.sleep(SWEEP_INTERVAL_MS);
      }
    });
  },
});
