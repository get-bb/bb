import { legacy, logger, storage, definePlugin } from "@get-bb/plugin-sdk/next";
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
import { sleep, sweepDueAutomations, SWEEP_INTERVAL_MS } from "./sweep.js";

export default definePlugin({
  inject: { legacy, logger, storage },
  async apply(ctx) {
    const bb = ctx.legacy;
    const db = ctx.storage.database();
    ctx.storage.migrate(db, migrations);
    const pluginDataDir = pluginDataDirFromDb(db);
    await ingestLegacyImport({ bb, db, pluginDataDir });
    const scriptRuns = createScriptRunScope();
    ctx.effect(() => () => scriptRuns.stop());

    const service = createAutomationService({
      bb,
      db,
      pluginDataDir,
      scriptRuns,
    });

    bb.rpc.register(automationRpcContract, createRpcHandlers(service));
    registerAutomationCli({ bb, service });

    ctx.on("thread.settled", (event) => {
      settleAutomationRunsForThread(bb, db, event);
    });

    bb.background.service("automation-sweep", {
      async start(signal) {
        let uncheckedRuns: ReadonlySet<string> = new Set(
          listRunningAutomationRuns(db).map((run) => run.id),
        );
        let serverHostId: string | null = null;
        while (!signal.aborted) {
          try {
            if (uncheckedRuns.size > 0) {
              uncheckedRuns = await reconcileRunningAutomationRuns(
                bb,
                db,
                uncheckedRuns,
              );
            }
            serverHostId ??= (await bb.sdk.system.config()).primaryHostId;
            await sweepDueAutomations(bb, db, {
              getRetryDecisions: () => ctx.get("provider-retry:decisions"),
              pluginDataDir,
              serverHostId,
              scriptRuns,
            });
          } catch (error) {
            ctx.logger.error(`Automation sweep failed: ${errorMessage(error)}`);
          }
          await sleep(SWEEP_INTERVAL_MS, signal);
        }
      },
    });
  },
});
