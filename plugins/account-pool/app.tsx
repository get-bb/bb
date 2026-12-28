import {
  Navigate,
  Providers,
  Shell,
  Threads,
  ThreadsView,
} from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { lazy } from "@get-bb/plugin/experimental-ui";
import { UsageReports } from "bb-plugin-bb--provider-usage/contract";
import { AccountPool } from "./src/contract.js";
import { PoolThreads } from "./src/thread-contract.js";

const AccountPoolSettings = lazy(() =>
  import("./settings-section.js").then((module) => ({
    default: module.AccountPoolSettings,
  })),
);
const AccountThreadLauncher = lazy(() =>
  import("./thread-accounts.js").then((module) => ({
    default: module.AccountThreadLauncher,
  })),
);
const AccountThreadPage = lazy(() =>
  import("./thread-accounts.js").then((module) => ({
    default: module.AccountThreadPage,
  })),
);
const ThreadAccountHeader = lazy(() =>
  import("./thread-accounts.js").then((module) => ({
    default: module.ThreadAccountHeader,
  })),
);

export default definePlugin({
  inject: [
    AccountPool,
    Navigate,
    PoolThreads,
    Providers,
    Shell,
    Threads,
    ThreadsView,
    UsageReports,
  ],
  apply(ctx) {
    ctx.shell.homepageSection.add({
      id: "account-thread",
      title: "Start with a specific account",
      component: AccountThreadLauncher,
    });
    ctx.shell.navPanel.add({
      id: "account-thread",
      title: "New account thread",
      path: "account-thread",
      icon: "MessageSquarePlus",
      hideFromNavigation: true,
      component: AccountThreadPage,
    });
    ctx.threadsView.headerRow.add({
      id: "account-routing",
      component: ThreadAccountHeader,
    });
    ctx.shell.settingsSection.add({
      id: "accounts",
      component: AccountPoolSettings,
    });
  },
});
