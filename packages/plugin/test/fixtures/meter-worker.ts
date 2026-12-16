import * as v from "valibot";
import { defineService, method, state } from "../../src/index.js";
import { definePlugin } from "../../src/host.js";
import { machineMethod, machineSignature } from "../../src/machine.js";
import { appendFileSync } from "node:fs";

const Meter = defineService(
  "meter/machine",
  {
    inspect: state({
      output: v.object({
        pid: v.number(),
        owner: v.string(),
        caller: v.string(),
        writes: v.number(),
        aborts: v.number(),
      }),
    }),
    write: method({
      id: v.string(),
      input: v.picklist(["exit", "wait", "finish"]),
      output: v.string(),
    }),
    invalid: method({ output: v.string() }),
  },
  { on: "host" },
);

const meter = definePlugin({
  provides: [Meter],
  apply(ctx) {
    const journal = process.env.METER_JOURNAL;
    if (!journal) throw Error("Expected an isolated journal");
    const record = (value: string) => appendFileSync(journal, value + "\n");
    let writes = 0,
      aborts = 0;
    ctx.effect(() => {
      record("start");
      return () => record(ctx.signal.aborted ? "disposed" : "still active");
    });
    ctx.provide(Meter, {
      inspect() {
        return {
          pid: process.pid,
          owner: ctx.pluginId,
          caller: this.pluginId,
          writes,
          aborts,
        };
      },
      async write(id, mode) {
        writes++;
        record("write " + id);
        if (mode === "exit") process.exit(17);
        if (mode === "wait") {
          const lease = this.retainWorker();
          await new Promise<void>((resolve) =>
            this.signal.addEventListener("abort", () => resolve(), {
              once: true,
            }),
          );
          aborts++;
          await lease.dispose();
        }
        return id;
      },
      invalid() {
        return JSON.parse("123");
      },
    });
  },
});
export default meter;
export async function request(name: string, args: string[]) {
  return {
    method: machineMethod(Meter.id, name),
    input: {
      signature: await machineSignature(meter.services),
      ownerId: "fixture",
      pluginId: "reader",
      args,
    },
  };
}
