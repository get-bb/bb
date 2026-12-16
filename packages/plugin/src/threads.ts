import * as v from "valibot";
import { defineService, event, method, hook } from "./contract.js";

const identifier = v.pipe(v.string(), v.nonEmpty());
const lifecycle = event(v.object({ threadId: identifier }));
export const Threads = defineService("threads", {
  listRunning: method({
    output: v.array(
      v.object({ id: identifier, hostId: v.nullable(identifier) }),
    ),
  }),
  recheckQueue: method({ output: v.null() }),
  beforeDispatch: hook({
    input: v.object({
      attempt: v.picklist(["start-turn", "join-turn"]),
      thread: v.object({ id: identifier, status: v.string() }),
      host: v.nullable(v.object({ id: identifier, name: v.string() })),
    }),
    output: v.variant("action", [
      v.strictObject({ action: v.literal("proceed") }),
      v.strictObject({
        action: v.literal("wait"),
        reason: v.pipe(v.string(), v.nonEmpty(), v.maxLength(200)),
        recheckAt: v.optional(
          v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))),
        ),
      }),
      v.strictObject({
        action: v.literal("reject"),
        message: v.pipe(v.string(), v.nonEmpty()),
      }),
    ]),
  }),
  idle: lifecycle,
  failed: lifecycle,
  archived: lifecycle,
  deleted: lifecycle,
});
