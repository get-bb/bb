import * as v from "valibot";
import { defineService, event, state } from "./contract.js";

const id = v.pipe(v.string(), v.nonEmpty());
export const Hosts = defineService(
  "hosts",
  {
    list: state({
      output: v.array(
        v.object({
          id,
          name: v.string(),
          status: v.picklist(["connected", "disconnected"]),
        }),
      ),
    }),
    lifecycle: state({
      output: v.array(
        v.object({
          id,
          status: v.picklist(["connected", "disconnected"]),
          lifecycle: v.object({ phase: v.pipe(v.string(), v.nonEmpty()) }),
        }),
      ),
    }),
    changed: event(
      v.strictObject({
        hostId: id,
        type: v.picklist(["connected", "disconnected", "updated"]),
      }),
    ),
  },
  { version: "1.1.0" },
);

export const workerExited = event(v.strictObject({ hostId: id }));
