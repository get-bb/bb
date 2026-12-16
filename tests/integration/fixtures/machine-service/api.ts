import { defineService, method, state } from "@get-bb/plugin";
import { workerExited } from "@get-bb/plugin/hosts";
import * as v from "valibot";

const id = v.pipe(v.string(), v.nonEmpty());
const snapshot = v.strictObject({
  owner: id,
  caller: id,
  bootId: id,
  writes: v.array(id),
  aborted: v.number(),
});
const mode = v.picklist(["finish", "wait", "timeout", "exit"]);
export const Machine = defineService(
  "meter/machine",
  {
    exited: workerExited,
    snapshot: state({ output: snapshot }),
    write: method({ id, input: mode, output: v.string() }),
  },
  { on: "host" },
);

export const Meter = defineService("meter", {
  inspect: state({
    user: true,
    id,
    output: v.strictObject({
      snapshot,
      instance: id,
      exits: v.array(id),
      connected: v.array(id),
      reconnected: v.array(id),
    }),
  }),
  run: method({
    user: true,
    id,
    input: v.strictObject({ job: id, mode }),
    output: v.string(),
  }),
  cancel: method({ user: true, id, output: v.null() }),
});
