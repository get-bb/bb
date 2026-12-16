import { appendFileSync } from "node:fs";
import { definePlugin } from "@get-bb/plugin/host";
import { Machine } from "./api.js";
import { journal } from "./journal.js";

export default definePlugin({
  provides: [Machine],
  apply(ctx) {
    const bootId = crypto.randomUUID();
    const writes: string[] = [];
    let aborted = 0;
    const record = (entry: string) => appendFileSync(journal, entry + "\n");
    ctx.effect(() => () => record("retired " + bootId));
    ctx.provide(Machine, {
      snapshot() {
        return {
          owner: ctx.pluginId,
          caller: this.pluginId,
          bootId,
          writes,
          aborted,
        };
      },
      async write(job, mode) {
        writes.push(job);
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
