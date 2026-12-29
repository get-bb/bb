import { defineService, event } from "@get-bb/plugin";
import { z } from "zod";

export const Share = defineService("bb--share", {
  /** Someone joined, left, got another role or name, opened a thread, or an agent asks. */
  changed: event(z.object({}), { access: "everyone" }),
});
