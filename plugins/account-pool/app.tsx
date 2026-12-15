import { definePlugin } from "@get-bb/plugin-sdk/next";
import { settingsSection } from "@get-bb/plugin-sdk/next/app";
import { experimental_lazy } from "@get-bb/plugin-sdk/app";

const AccountPoolSettings = experimental_lazy(() =>
  import("./settings-section.js").then((module) => ({
    default: module.AccountPoolSettings,
  })),
);

export default definePlugin({
  runtime: "app",
  inject: ["slots"],
  apply(ctx) {
    ctx.slots.register(settingsSection, {
      id: "accounts",
      component: AccountPoolSettings,
    });
  },
});
