import { NavigationHeader } from "./contract.js";
import { showBack } from "./app/BackAction.js";
import { Shell } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { Rail, RailNewThreadButton } from "./app/Rail.js";
import { TopList } from "./app/TopList.js";

export default definePlugin({
  inject: [Shell],
  provides: [NavigationHeader],
  apply(ctx) {
    ctx.provide(NavigationHeader, { showBack });
    ctx.shell.sidebarNavigation.add({
      id: "rail",
      title: "Rail",
      description: "Icons on the left edge",
      placement: "rail",
      component: Rail,
      headerComponent: RailNewThreadButton,
    });
    ctx.shell.sidebarNavigation.add({
      id: "top-list",
      title: "Top list",
      description: "Labeled rows above the thread list",
      placement: "list",
      component: TopList,
    });
  },
});
