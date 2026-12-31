import { Device, Navigate, Shell } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { lazy } from "@get-bb/plugin/ui";
import { AccountPool } from "./src/contract.js";

const AccountPoolSettings = lazy(() =>
  import("./settings-section.js").then((module) => ({
    default: module.AccountPoolSettings,
  })),
);

export default definePlugin({
  inject: [Device, AccountPool, Navigate, Shell],
  apply(ctx) {
    ctx.shell.settingsSection.add({
      id: "accounts",
      component: AccountPoolSettings,
    });
  },
});
