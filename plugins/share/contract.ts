import { defineService, event } from "@get-bb/plugin";
import { z } from "zod";

export const Share = defineService("bb--share", {
  /** Someone joined, left, got another role or name, or opened a thread. */
  changed: event(z.object({}), { access: "everyone" }),
});
