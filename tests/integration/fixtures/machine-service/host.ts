import { join } from "node:path";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
} from "node:fs";
import { WorkerPaths, definePlugin } from "@get-bb/plugin/host";
import { Machine } from "./api.js";
import { journal } from "./journal.js";

export default definePlugin({
  inject: [WorkerPaths],
  provides: [Machine],
  apply(ctx) {
    const bootId = crypto.randomUUID();
    const permanent = join(ctx.storagePaths.data(), "marker");
    const fresh = join(ctx.storagePaths.temp(), "scratch");
    writeFileSync(fresh, bootId, { flag: "wx" });
    const marker = existsSync(permanent)
      ? readFileSync(permanent, "utf8")
      : bootId;
    if (marker === bootId) writeFileSync(permanent, bootId, { flag: "wx" });
    const writes: string[] = [];
    let aborted = 0;
    const record = (entry: string) => appendFileSync(journal, entry + "\n");
    ctx.effect(() => () => record("retired " + bootId));
    const emitter = ctx.provide(Machine, {
      snapshot() {
        return {
          owner: ctx.pluginId,
          caller: this.pluginId,
          marker,
          bootId,
          writes,
          aborted,
        };
      },
      async write(job, mode) {
        if (mode === "watch") {
          await this.watch(
            { rootPath: ctx.storagePaths.temp(), ignoredPaths: ["out"] },
            (event) =>
              emitter.emit("progress", { job: job + ":" + event.kind }),
          );
          return "watching";
        }
        writes.push(job);
        await emitter.emit("progress", { job });
        record("write " + job);
        if (mode === "exit") process.exit(17);
        if (mode === "wait" || mode === "timeout") {
          await new Promise<void>((resolve) =>
            this.signal.addEventListener("abort", () => resolve(), {
              once: true,
            }),
          );
          aborted++;
        }
        return job;
      },
    });
  },
});
