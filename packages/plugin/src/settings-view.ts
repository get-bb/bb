import * as v from "valibot";
import { defineService, slot } from "./contract.js";

const options = v.strictObject({
  title: v.optional(v.string()),
  description: v.optional(v.string()),
  page: v.optional(v.literal("mobile")),
});
export function readPanel(value: unknown) {
  return Object.freeze(v.parse(options, value));
}
export const SettingsView = defineService(
  "settings/view",
  {
    panel: Object.freeze({ ...slot<Record<string, never>>(), options }),
    section: slot<Record<string, never>>(),
  },
  { on: "app", version: "1.1.0" },
);
