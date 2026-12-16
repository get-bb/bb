import { definePlugin } from "@get-bb/plugin/app";
import { ConcurrencyLimitSettings } from "../../../plugins/concurrency-limit/settings.js";
import { appServices } from "./api.js";

export default definePlugin({
  ...appServices,
  apply(ctx) {
    ctx.settingsView.section.add({
      id: "configuration",
      component: () => (
        <ConcurrencyLimitSettings limits={ctx.concurrencyLimitLimits} />
      ),
    });
  },
});
