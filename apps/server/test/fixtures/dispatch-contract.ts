import { defineService, method, state, event, hook } from "@get-bb/plugin";
import { z } from "zod";

export const Gate = defineService("dispatch/gate", {
  running: state({ id: z.string().regex(/^project_/u), output: z.number() }),
  recheck: method({ input: z.string(), output: z.string() }),
  idle: event(z.string()),
  before: hook({
    input: z.string(),
    output: z.enum(["proceed", "wait", "reject"]),
  }),
});
