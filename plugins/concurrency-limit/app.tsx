import { definePlugin } from "@get-bb/plugin-sdk/next";
import { settingsSection } from "@get-bb/plugin-sdk/next/app";
import { createContextHook } from "@get-bb/plugin-sdk/next/react";
import { limits } from "./configuration.js";

import { ConcurrencyLimitSettings } from "./settings.js";
function Section() {
  const { limits } = useEntry();
  return <ConcurrencyLimitSettings limits={limits} />;
}
const entry = definePlugin({
  runtime: "app",
  inject: ["slots", limits],
  apply(ctx) {
    ctx.slots.register(settingsSection, {
      id: "configuration",
      component: Section,
    });
  },
});
const useEntry = createContextHook<typeof entry>();
export default entry;
