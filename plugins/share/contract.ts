import { defineService, event } from "@get-bb/plugin";
import { z } from "zod";

export const Share = defineService("bb--share", {
  changed: event(z.object({}), { access: "everyone" }),
});
